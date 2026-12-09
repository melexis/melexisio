// Serial terminal: a drawer at the bottom of the page for typing commands to
// the board, with the log of what went over the wire.
//
// Typed commands go through the same queue as the page's own (Link.query), so
// they cannot land in the middle of a measurement's exchange. The page's
// traffic is hidden unless "Show page traffic" is ticked: a running stream
// sends dozens of commands a second and would bury what you typed.
//
// The MLX90396's own commands (SM X0 Y0 Z0, RM T, RR 0x25, WR, EX, HR, HS, RT)
// can be typed or clicked too: ../chipcmd.js builds the bytes, the chip layer
// adds the CRC and the I²C framing, and the decoded reply goes in the log.

import { $, loadPref, savePref, download, timestamp } from './common.js';
import { CHIP_COMMANDS, isChipCommand, parseChipCommand, describeReply } from '../chipcmd.js';
import { maskOf, resetTook } from '../mlx90396.js';
import { initBuilder } from './builder.js';

// The view draws at most MAX_VIEW lines; the log keeps MAX_KEPT for Save
// (a stream makes two MOSI/MISO lines per sample).
const MAX_VIEW = 1000;
const MAX_KEPT = 20000;
const MAX_HISTORY = 50;

export function initTerminal(ctx) {
  const { link } = ctx;
  const panel = $('terminal');
  const out = $('term-log');
  const input = $('term-input');
  const showPage = $('term-page');
  const showChip = $('term-chip');
  const openBtn = $('btn-terminal');

  const entries = [];            // { text, cls, source }
  const history = loadPref('termHistory', []);
  let historyAt = history.length;
  let draft = '';

  showPage.checked = loadPref('termShowPage', false);
  showChip.checked = loadPref('termShowChip', true);

  const isOpen = () => !panel.classList.contains('hidden');
  const visible = e => (e.source === 'page' ? showPage.checked : e.source === 'chip' ? showChip.checked : true);

  function append(e) {
    const span = document.createElement('span');
    span.className = e.cls;
    span.textContent = e.text;
    out.appendChild(span);
  }

  function trimView() {
    while (out.childNodes.length > MAX_VIEW) out.removeChild(out.firstChild);
  }

  function stickToBottom(fn) {
    const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
    fn();
    if (atBottom) out.scrollTop = out.scrollHeight;
  }

  function rebuild() {
    out.replaceChildren();
    const shown = entries.filter(visible);
    for (const e of shown.slice(-MAX_VIEW)) append(e);
    out.scrollTop = out.scrollHeight;
  }

  // Everything is kept; the view only draws while the drawer is open, so a
  // stream running with the drawer closed costs nothing.
  function add(text, cls = 'log-rx', source = 'system') {
    const e = { text, cls, source, t: Date.now() };
    entries.push(e);
    if (entries.length > MAX_KEPT) entries.splice(0, entries.length - MAX_KEPT);
    if (isOpen() && visible(e)) stickToBottom(() => { append(e); trimView(); });
  }

  function setOpen(open) {
    panel.classList.toggle('hidden', !open);
    document.body.classList.toggle('terminal-open', open);
    openBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      rebuild();
      input.focus();
    }
    window.dispatchEvent(new Event('resize'));
  }

  function remember(cmd) {
    if (history[history.length - 1] !== cmd) history.push(cmd);
    while (history.length > MAX_HISTORY) history.shift();
    historyAt = history.length;
    draft = '';
    savePref('termHistory', history);
  }

  async function send(raw) {
    const cmd = raw.trim();
    if (!cmd) return;
    remember(cmd);
    if (isChipCommand(cmd)) return sendChip(cmd);
    if (!link.connected) {
      add('[TERMINAL] Not connected - press Connect USB first.\n', 'log-badprompt', 'user');
      return;
    }
    // The part's absolute maximum is 4.0 V; the page never offers 5 V.
    if (/^:VDD:5V/i.test(cmd) && !window.confirm('5 V is above the MLX90396 absolute maximum of 4.0 V and can damage the part. Send :VDD:5V anyway?')) {
      add('[TERMINAL] :VDD:5V not sent.\n', 'log-badprompt', 'user');
      return;
    }
    if (link.isScpi) {
      try {
        await link.query(cmd, { timeoutMs: 5000, source: 'user' });
      } catch (err) {
        // A non-OK prompt is already in the log; a timeout or a closed port is not.
        if (!/→ \(/.test(err.message)) add(`[TERMINAL] ${err.message}\n`, 'log-badprompt', 'user');
      }
    } else {
      try { await link.sendLine(cmd); }
      catch (err) { add(`[TERMINAL] ${err.message}\n`, 'log-badprompt', 'user'); }
    }
  }

  // --- Chip commands ---
  // RM with no channels reads those of the last SM/SB/SWOC, whoever sent it
  // (the chip object keeps it); before any, the Measurement tab's selection.
  const TONE_CLASS = { good: 'log-okprompt', warn: 'log-warn', bad: 'log-badprompt' };
  const hexBytes = bytes => bytes.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  const say = (text, cls = 'log-badprompt') => add(`[TERMINAL] ${text}\n`, cls, 'user');

  async function sendChip(line) {
    add(`> ${line}\n`, 'log-tx', 'user');
    const chip = ctx.chip();
    if (!chip) {
      say(link.connected ? 'Chip commands need the Melexis IO with the bus up (see Connection).' : 'Not connected - press Connect USB first.');
      return;
    }
    if (ctx.activity.current) {
      say(`${ctx.activity.current.name} is running: stop it first, or its commands and yours would mix on the bus.`);
      return;
    }
    const pageMask = ctx.measurement?.channels.length ? maskOf(ctx.measurement.channels) : null;
    const cmd = parseChipCommand(line, { lastMask: chip.lastMask ?? pageMask });
    if (cmd.error) { say(`${cmd.name}: ${cmd.error}`); return; }
    if (cmd.permanent && !window.confirm('HS stores the registers in the chip\'s NVRAM permanently.\n\n'
      + 'It only sticks with the keys written first (WR 0x43 0x9952, then WR 0x44 0x84DE); '
      + 'the NVRAM tab\'s Store (HS) does that for you.\n\nSend HS?')) {
      say('HS not sent.');
      return;
    }
    let res;
    try {
      res = await chip.command(cmd.bytes, cmd.dataLen);
    } catch (err) {
      say(`${cmd.name} failed: ${err.message}`);
      return;
    }
    const r = describeReply(cmd, res, { crc: chip.crc });
    // The bytes are on the MOSI / MISO line already when that is shown.
    const bytes = showChip.checked ? '' : `  [MOSI ${hexBytes(res.tx)} · MISO ${res.rx.length ? hexBytes(res.rx) : 'none'}]`;
    add(`${r.text}${bytes}\n`, TONE_CLASS[r.tone], 'user');
    if (cmd.permanent) say('Check it stuck: HR (recall), then RR the register.', 'log-rx');
    if (cmd.name === 'RT') await new Promise(r => setTimeout(r, 5));   // POR to READY is 0.6-1.2 ms (§2.7)
    // An RT over I²C gets no reply (the part is restarting): read the flags to
    // show whether the reset took. That read clears RST, so it goes to
    // Diagnostics too.
    let ok = res.crcOk;
    if (res.noReply) {
      try {
        const flags = await chip.readFlags();
        ctx.diagnostics?.record(flags, 'Terminal RT');
        ok = resetTook(flags);
        say(ok === null ? 'Could not read 0x42 to check the reset.'
          : ok ? 'RST is set in 0x42: the reset took (reading it cleared RST).'
            : 'RST is not set in 0x42: the part did not reset.', ok ? 'log-okprompt' : 'log-badprompt');
      } catch (err) {
        ok = false;
        say(`Checking the reset failed: ${err.message}`);
      }
    }
    // Keep the NVRAM tab's VDD / INPUT setting in step with the part.
    // HR and RT reload every register from NVRAM: the NVRAM tab drops its
    // "changed here" marks and re-reads its table (0x25 included).
    if (ok && (cmd.name === 'HR' || cmd.name === 'RT') && ctx.nvramReloaded) {
      await ctx.nvramReloaded(`${cmd.name} (terminal)`);
    } else if (ok && (cmd.name === 'HR' || cmd.name === 'RT' || (cmd.name === 'WR' && cmd.reg === 0x25))) {
      await ctx.refreshVddInput?.();
    }
  }

  // Buttons: one that needs arguments shows them in small type ("RR addr")
  // and opens the command builder (./builder.js) for them; the rest send at
  // once. (A trailing "…" read as a cut-off label.)
  const builder = initBuilder(ctx, { send });
  const chipBar = $('term-chip-cmds');
  for (const c of CHIP_COMMANDS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ds-button ds-button--ghost ds-button--sm term-cmd';
    b.append(c.name);
    if (c.args) {
      const arg = document.createElement('span');
      arg.className = 'term-cmd__args';
      arg.textContent = c.args;
      b.append(arg);
    }
    b.setAttribute('aria-label', `${c.name}: ${c.help} (${c.template ? 'opens the command builder' : 'sends now'})`);
    b.title = c.template ? `${c.help}. Opens the command builder below; typing "${c.template}" in the input does the same.` : `${c.help}. Sends ${c.name} now.`;
    b.addEventListener('click', () => {
      if (!c.template) { builder.close(); send(c.name); return; }
      builder.open(c.name);
    });
    chipBar.appendChild(b);
  }
  $('term-chip-help').addEventListener('click', () => {
    add('Chip commands (sent with the CRC and framing the connection uses):\n', 'log-okprompt', 'user');
    for (const c of CHIP_COMMANDS) add(`  ${(c.template || c.name).padEnd(16)} ${c.help}\n`, 'log-rx', 'user');
    add('  Channels: X0 Y0 Z0 X1 Y1 Z1 X2 Y2 Z2 X3 Y3 Z3 X02 Y02 Z02 X13 Y13 Z13 VDD (up to 6), or a mask like 0xE0000.\n', 'log-rx', 'user');
    add('  Values are raw LSB. Numbers: 0x25, 25h or decimal.\n', 'log-rx', 'user');
    add('  Buttons that show arguments open the command builder (fields, the line it makes, the bytes); the others send at once.\n', 'log-rx', 'user');
    add('  Example, unlock the NVRAM: WR 0x43 0x9952, then WR 0x44 0x84DE (the builder\'s Unlock sends both). Lock: the same with 0x0000.\n', 'log-rx', 'user');
  });

  $('term-form').addEventListener('submit', e => {
    e.preventDefault();
    const cmd = input.value;
    input.value = '';
    send(cmd);
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowUp' && history.length) {
      if (historyAt === history.length) draft = input.value;
      historyAt = Math.max(0, historyAt - 1);
      input.value = history[historyAt];
      e.preventDefault();
    } else if (e.key === 'ArrowDown' && historyAt < history.length) {
      historyAt++;
      input.value = historyAt === history.length ? draft : history[historyAt];
      e.preventDefault();
    } else if (e.key === 'Escape') {
      setOpen(false);
      // The button sits in the Help panel; with the panel closed, focus Help instead.
      (openBtn.offsetParent ? openBtn : $('btn-open-help'))?.focus();
    }
  });

  panel.querySelectorAll('[data-cmd]').forEach(btn => {
    btn.addEventListener('click', () => send(btn.dataset.cmd));
  });

  showPage.addEventListener('change', () => {
    savePref('termShowPage', showPage.checked);
    rebuild();
  });
  showChip.addEventListener('change', () => {
    savePref('termShowChip', showChip.checked);
    rebuild();
  });

  // Everything kept, shown or not, with the time of each line.
  $('term-save').addEventListener('click', () => {
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const stamp = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`; };
    const lines = entries.map(e => `${stamp(e.t)} ${e.source.padEnd(6)} ${e.text.replace(/\s+$/, '')}`);
    download(`dvk90396-log-${timestamp()}.txt`, `${lines.join('\r\n')}\r\n`);
  });

  $('term-clear').addEventListener('click', () => {
    entries.length = 0;
    out.replaceChildren();
  });

  $('term-close').addEventListener('click', () => setOpen(false));
  openBtn.addEventListener('click', () => setOpen(!isOpen()));

  // Ctrl+` toggles the drawer, also with the Help panel (and so its button) closed.
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key === '`') {
      e.preventDefault();
      setOpen(!isOpen());
    }
  });

  // Arduino stream lines are the device's own output: page traffic.
  link.addEventListener('line', e => add(e.detail + '\n', 'log-rx', 'page'));

  function renderTarget() {
    const t = $('term-target');
    if (!link.connected) t.textContent = 'not connected';
    else if (link.isScpi) t.textContent = `Melexis IO · ${link.busText()}`;
    else t.textContent = 'Arduino stream (raw lines, no prompt)';
  }
  ctx.onChange(renderTarget);
  renderTarget();

  return { add };
}
