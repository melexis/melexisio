# DVK90396 — Help

The development-kit page for the **MLX90396**, driven through the **Melexis IO** board over SPI
or I²C. It runs in **Chrome or Edge** on a desktop, from `https://` or `http://localhost`.
Nothing is installed and no admin rights are needed: Web Serial is part of the browser.

The chip commands follow the MLX90396 datasheet **Revision 001** (29 October 2026).

The pictures in this help were taken with the page's built-in simulated board, so their numbers
are not from a real part.

---

## Quick start

1. Plug the Melexis IO board into the computer with the USB cable, and the DVK into the board.
2. Click **Connect USB**. In the window, keep **SCPI Bridge (Melexis IO)**, pick the **Bus** that
   matches the DVK's wiring, and click **Open Serial Port**.
3. Pick the board in the browser's list and click **Connect**. The window shows the bus coming up
   and then **MLX90396 answered**. Click **Close**.
4. On the **Measurement** tab, tick channels (or click **XYZ pixel 0**) and click **Start**.
5. For the magnets, open the **Magnet** tab, pick the magnet that is on the DVK, and click
   **Start** in the view.
6. When you are done, click **Stop**, then **Disconnect** in the Connection window before you
   unplug the board.

## The top bar

![The title, the status line, the Connection and Help buttons, and the three tabs](resources/help/toolbar.png)

- Under the title, the status line shows the connection (for example "Bus ready (SPI, cable
  (:SPI), 115200 baud)"). While something runs, a badge beside it names it: **Measurement**,
  **Calibration** (the Magnet tab's Joystick and Angle loop), **NVRAM read** or **I²C scan**.
- **Connect USB** opens the connection window; once connected the button reads **Connection**
  and opens the same window. **Help** opens this help beside the page; the page keeps working
  while it is open.
- The help's own bar holds two buttons: **Terminal** opens the serial terminal at the bottom
  of the page, and **Open in new window** moves the help into its own window. **Ctrl+`** opens
  the terminal without the help.
- The tabs: **Measurement**, **NVRAM** and **Magnet**.
- **Hide menus** hides the title row and the Triaxis link, to give the data more room. The
  button then reads **Show menus**. The terminal still opens with **Ctrl+`**.

## Connecting

![The connection window before connecting, with its default settings (simulation)](resources/help/connect.png)

The window is titled **Hardware Connection** until the board is connected.

The page always talks to the DVK through the Melexis IO (its SCPI commands).

- **Serial Baud Rate**: leave it at **115200** unless told otherwise.
- **Bus**: it must match how the DVK is wired and which bus the part speaks. On auto (the
  factory setting of NV_COMM_SEL), the MS_A0_A1 pin decides when the part starts: below ⅛ VDD
  SPI, above that I²C. To make the part speak one bus whatever the pin, see **Changing the bus
  (NV_COMM_SEL)** under the NVRAM tab.

| Bus | What the page sends to set it up | Supply |
|---|---|---|
| SPI · cable connection (:SPI) | `:SPI:Init 0`, `:CON:CS1:GPIO:INIT:OUT 0`, `:SPI:BUFfer 1,1,1,1,0`, `:VDD:3V3` | switched on by the page |
| SPI · header connection (DMB, :SPI2) | `:SPI2:Init 3`, `:RX:GPIO:INIT:OUT 1`, `:SPI2:SET:CS0 0`, `:SPI2:CPOL 1`, `:SPI2:CPHA 1`, `:SPI2:PRESCaler 64`, then the power cycle below with A0 low | relay S1 on the DMB, switched by A1 |
| I²C · cable connection (:I2C) | `:I2C:INIT`, `:I2C:FREQuency <speed>`, `:VDD:3V3` | switched on by the page |
| I²C · header connection (DMB) | `:I2C:INIT`, `:I2C:FREQuency <speed>`, then the power cycle below with A0 released, then `:A0:GPIO:INIT:OUT 1` | relay S1 on the DMB, switched by A1 |

Before these, the page always sends `*IDN?` and shows the answer as **Board**.

- **The header connections are for the EVB90396 on the DMB_Melexis.IO rev1.0** daughter
  board, plugged onto the Melexis IO's headers. No wires are needed. The DMB routes:
  - SPI2 (**MO**, **MI**, **SCK**) to the part, with **RX** as chip select CS_B;
  - the board's I²C (**SDA**, **SCL**) to the part;
  - **A0** to MS_A0_A1: low for SPI, high for I²C at address **0x13**;
  - **A1** (3V3_EN) to photo relay S1, which gives the EVB its 3.3 V. It is **active low**: the
    part has 3.3 V only while A1 is low;
  - **A2** (5V_EN) to relay S2, the EVB's 5 V. The page never drives A2, so 5 V stays off.
- **The part picks its bus when it powers up**, so connecting power-cycles it: A1 high and A0
  low for 0.3 s, then A0 set for the bus, then A1 low. A0 is held low while the supply is off,
  because a high MS pin would keep the part powered through that pin.
- **Supply** on the Connection tab switches relay S1 (A1) on these connections, not the
  board's VDD. **Off**, then **3.3 V on**, power-cycles the part.
- **The header connections need Melexis IO firmware v1.4.0 or newer.** With older firmware,
  every SPI2 reply reads 0x00, and the page refuses to connect. Update it on the
  **DFU update** page in Tools.
- **Never send `:SPI2:Init 0` in the terminal on the DMB.** SPI2's default chip select CS0 is
  A2, and that would switch the EVB's 5 V relay on.
- **No valid answer, MISO all 0x00 or 0xFF**: measure the EVB's **+3.3V** pin. 0 V means relay
  S1 is off. With 3.3 V there, check the firmware version and that NV_COMM_SEL is not forced to
  I²C.
- The header connections follow the Melexis test driver that passed on this stack in
  December 2026. The page's own version was first tried on a part in December 2026.
- **I²C with the SPI cable plugged in too does not work on the DVK.** The SPI cable's SCLK and
  MOSI are the same pins of the part as SCL and SDA, and the SPI cable holds SCL low. Nothing the
  Melexis IO can be told releases it. Unplug the SPI cable for I²C, also before the board is
  reset. A bus change that needs both cables is done one cable at a time: see **Changing the
  bus (NV_COMM_SEL)** under the NVRAM tab.
- For I²C also give:
  - **I²C address (7-bit)**: 0x08 to 0x77. The MS_A0_A1 pin sets the two low bits, so an
    MLX90396 is at 0x10 to 0x13; **pin tied to VDD gives 0x13**. A part set to I²C only
    (NV_COMM_SEL = `10`) answers at the register's address instead, **0x12** on a factory part.
    Not sure? Connect anyway and use the scan.
  - **I²C speed**: 100 kHz, 400 kHz (default) or 1 MHz.
- The window remembers these settings in this browser.
- **Open Serial Port** asks the browser for the port. If the browser has no Web Serial, the
  button is greyed and the window says why.

## Connection window

![The connection window after connecting over SPI (simulation)](resources/help/connection.png)

Once connected, the window stays open, is titled **Connection**, and shows four cards. The
**Connection** button in the top bar (**Connect USB** before connecting) opens it again at any
time. **Disconnect** and **Close**
are at the bottom; **✕**, Esc and a click beside the window close it too.

- **Connection**: driver, port (USB VID and PID), baud rate, **Board** (the `*IDN?` answer),
  bus and supply.
- **Chip**
  - **Test connection** runs by itself once the bus is up, and again whenever you click it. It
    stops anything running first. It sends an exit-to-READY command and checks the reply. If
    that fails, it tries again with the CRC switched, and if that works it switches the page's
    CRC setting to match. It then reads NV_COMM_CRC, NV_COMM_SEL, NV_COMM_I2C_ADDR and the
    warning (0x42) and error (0x41) registers. **RST** after power-up is normal.
  - NV_COMM_I2C_ADDR shows the register's value, 0x12 from the factory. On auto it is not the
    bus address, because the pin sets the low bits (see Connecting). With NV_COMM_SEL = I²C only,
    it is the bus address.
  - **CRC-8 on commands and replies (NV_COMM_CRC)**: the page must match the part's
    NV_COMM_CRC. On by default and remembered.
  - **Read flags** reads 0x42 and 0x41, which clears them on the part. The result also lands
    in the Measurement tab's Diagnostics.
  - **Reset chip** sends RT: the part restarts with its NVRAM settings. The page then reads the
    flags, and the NVRAM tab reads its table again. Over I²C the RT gets no reply (the part
    restarts before the board reads it), so the page looks for **RST** in 0x42 instead: set
    means the reset took.
- **I²C bus** (I²C only)
  - Type a new address and click **Use**, or change the clock, while connected.
  - **Scan 0x10–0x13** tries the four MLX90396 addresses. **Scan all 0x00–0x7F** tries every
    7-bit address and takes a few seconds; **Stop scan** ends it. Each address that answers
    gets a **Use** button.
  - The result counts how the board replied: acknowledged, **NACK** (nobody there), no reply,
    or another error, and says what to check.
  - When the connection test gets no answer over I²C, the page also reads whether SCL and SDA
    sit high or low and explains it: a line held low means something drives it; both high
    means the lines are free but the part is not answering at that address.
- **SPI bus** (SPI only): mode 3, MSB first, one chip-select window per command. The clock runs
  at the board's default.
- **Supply**: **Read** reads the board's VDD, **3.3 V on** and **Off** switch the rail. 5 V is
  not offered: the part's absolute maximum is 4.0 V. On the header connections **3.3 V on** and
  **Off** switch relay S1 on the DMB (A1) instead.

Unplugging the board closes the connection by itself.

## Measurement tab

![The Measurement tab measuring pixel 0 in single mode (simulation)](resources/help/measurement.jpg)

### Command card

- **Command**
  - **SM · single**: one measurement per read. The page sends SM, then reads the result until
    DRDY is set.
  - **SB · burst**: the part measures on its own timer (NV_BURST_DATA_RATE, NVRAM tab).
  - **SWOC · wake-up on change**: the part only reports when a channel moves past its threshold
    (NV_WOC_MEASx_THRESH).
- **Read every (ms)**: how often the page reads, 0 to 5000 ms (default 50).
- **Units**: **Raw LSB**, or **mT, mT/mm (factory gain)**: 20 counts per mT for one pixel, 120
  counts per mT/mm for the gradients. These hold only at the factory gain. Units changes the
  numbers; the bars and the plot stay in LSB.
- **Temperature**: also read the temperature (it comes first in the reply, and is extra to the
  six channels).
- **T_BLANK** (SM only): the temperature is measured but not stored, so it cannot be read and
  is not used for compensation; several SMs then share one temperature compensation.
  - The Temperature reading then shows **not stored (T_BLANK)**. The magnetic values look the
    same; only the compensation behind them changes.
  - With SB or SWOC selected the box is greyed out and cannot be ticked. Pick **SM · single**
    first.
- **Start** runs the loop, **Single shot** measures once, **Stop** stops. While running, the
  command and the channels are locked.
- **Channels**: X, Y, Z of pixels 0 to 3, the gradients X02, Y02, Z02 (pixel 0 minus pixel 2)
  and X13, Y13, Z13 (pixel 1 minus pixel 3), and **VDD / INPUT**.
  - Pick up to **six**. **VDD / INPUT counts as one** of the six; the temperature does not.
  - Shortcuts: **XYZ pixel 0**, **Z all pixels**, **All gradients**, **SFI set** (X02, Z02,
    Y13, Z13) and **Clear**.

The Measurement tab's settings are remembered in this browser, except T_BLANK.

### Readings

- One bar per channel, with its value. A bar turns red at the 12-bit limit (±2047), where the
  channel clips.
- **Temperature** in °C, with the raw word.
- **Status**: the status byte, decoded (mode, ERROR, WARN, DRDY).
- **Sample period**: the time between reads, averaged.
- **Missed (counter)** (SB and SWOC): samples the page did not read, from the status byte's
  3-bit counter. After a long gap it is an estimate from NV_BURST_DATA_RATE, shown as "≈".
  In SM it reads "n/a (SM)".

### Diagnostics (status flags)

One LED for every bit of the INFO/WARN register (0x42) and the ERROR register (0x41). An LED
stays lit once its flag was seen (with a count from the second time) until **Clear**, which only
clears the display, not the part.

- Every reply of the Measurement loop and of **Single shot** starts with a status byte. The page
  watches its WARN and ERROR bits, which costs nothing on the bus.
- With **Read when WARN / ERROR is flagged** ticked, a status byte with either bit set makes the
  page read both registers (at most twice a second). Reading them clears the flags on the part.
  In burst and WOC the page exits the mode, reads and restarts it; that gap is not counted as
  missed.
- Untick it and nothing is read: click **Stop**, then **Read flags** in the Connection window.
- **Read flags**, the connection test, **Reset chip** and an `RT` typed in the terminal land
  here too.
- The line under the LEDs gives the last read: time, source and both register words. **Read
  log** (click to open) lists the last 12 reads with each flag's meaning.

**INFO / WARN (0x42), bit 0 first**

- **MI6**: more than 6 measurements requested
- **RST**: reset (normal after power-up or RT)
- **OVF**: ADC overflow - field too strong for the gain
- **SEC**: NVRAM single error corrected on recall
- **OV_VDDD**: digital supply overvoltage
- **UV_VDD**: supply undervoltage
- **OV_VDD**: supply overvoltage
- **UV_TEMP**: undertemperature
- **OV_TEMP**: overtemperature
- **WOC_M1** to **WOC_M6**: wake-up on change by measurement 1 to 6
- **WOC_T**: wake-up on change by temperature

**ERROR (0x41), bit 0 first**

- **CE_CRC**: command CRC error
- **CE_INVALID**: command rejected (invalid now, or during memory access)
- **DED**: NVRAM double error on recall
- **CRCERR**: port CRC error
- **BUS_ERROR**: internal bus error - often a register access during a measurement
- **DIAG_ADC**: ADC diagnostic failed
- **DIAG_LFO**: low-frequency oscillator fault
- **DIAG_OSC**: oscillator fault
- **DIAG_DIE**: die ring crack
- **DIAG_HP**: Hall element or gain chain fault
- **DIAG_INTB**: INT_B readback fault (set NV_DIAG_INTB_DIS if INT_B is not wired)

### Angle formulas

The foot of the Command card shows how the Magnet tab turns readings into angles, for the
magnet picked there (the **Magnet** select here is the same setting). It is for reference: the
Measurement tab itself does not compute angles.

- **Legacy 3D Hall** (sensitive to stray fields) uses the field averaged over the four
  pixels: Bx = (X0 + X1 + X2 + X3) / 4, and likewise By and Bz.
- **SFI** (immune to stray fields) uses the chip's own gradient channels
  X02 = X0 − X2, Z02 = Z0 − Z2, Y13 = Y1 − Y3 and Z13 = Z1 − Z3.

| Magnet | Legacy | SFI |
|---|---|---|
| 0 · Joystick with push | α, β (below) | α, β (below), Normal or Enhanced |
| 1 · 2-pole magnet knob with push | θ = atan2(By, Bx) | θ = atan2(Z13, Z02) |
| 2 · Linear slider (slides along Y, turns in YZ) | θ = atan2(Bz, By) | θ = atan2(Z13, Y13) |
| 3 · Off-axis magnet holder, turns in XZ | θ = atan2(Bz, Bx) | θ = atan2(Z02, X02) |
| 3 · Off-axis magnet holder, turns in YZ | θ = atan2(Bz, By) | θ = atan2(Z13, Y13) |

- **Joystick**: α = atan2(√(Bz² + (k1·(By − o11·Bz))²), Bx − o12·Bz), and β likewise with k2,
  o21 and o22. With the defaults (k = 1, o = 0) that is α = atan2(√(Bz² + By²), Bx).
- **SFI Normal | Enhanced** (joystick only, in the SFI column): Normal is
  atan2(X02, Z02) / atan2(Y13, Z13) with no constants; Enhanced (the default) uses k1, k2 and
  o11 to o22 as shown. It changes only the SFI side, and it is the same setting as the formula
  in the Joystick view's **Calibration Tuning**.
- The line under the block says how the picked magnet moves the field.
- Hover a column for what its symbols mean, and the block for the constants in use.

### Raw data plot

One line per selected channel, in raw LSB, read by read. The temperature is not plotted (it is
in °C). In burst and WOC only reads with new data (DRDY) are plotted.

- **Keep**: 100, 250, 500 (default) or 1000 reads.
- **Full scale (±2048)** fixes the axis. Otherwise it fits the data.
- Dashed red lines mark the 12-bit limits (+2047, −2048) when they are inside the axis.
- Click a channel in the legend to hide its line; the legend also shows each latest value.
  Hover the plot for the values at one read.
- **Pause** freezes the plot (new reads are dropped until **Resume**). **Clear** empties it, and
  so does changing the channels. **Export CSV** saves every kept read of every channel, hidden
  lines included.

## NVRAM tab

![The NVRAM tab after Read all (simulation)](resources/help/nvram.jpg)

Anything running (a measurement, the Magnet loop) is stopped first, because the part refuses
register commands while it measures.

- **Read all** reads registers 0x00 to 0x38, the working copy of the NVRAM. The summary line
  says how many words were read and checks the NVRAM CRC (below).
- The table, one block per register:
  - **Addr**, **Word** and the **bit map**: one LED per bit, bit 15 on the left, lit = 1.
    Neighbouring fields alternate ring colours, unused bits are dashed. Hover a bit for its
    field.
  - One line per field: **Bits**, **Parameter**, **Value** (decimal, and hex for fields wider
    than 3 bits) and **Description**. Below 1000 px wide the Description column is hidden;
    hover the row for it.
  - **Filter by name or address** narrows the table (address, field names, descriptions).
  - 0x28 to 0x31 are Melexis read-only and grey. 0x38 (the NVRAM CRC-16) is shown, not edited.
- **Editing.** Every edit is one register write: the page unlocks the write protection, writes,
  reads back and locks again. It changes the registers only; nothing is permanent until
  **Store (HS)**.
  - Type a new **Value** and press Enter (or leave the field). Decimal, `0x1F`, `1Fh` and
    `0b101` all work. Only that field changes; the rest of the word is kept.
  - Or type a whole **Word** (`0x0265`), or click a bit in the map to toggle it.
  - A value out of range, or not a number, is marked red and not written. **Esc** puts it back.
  - The table then shows what the part read back, and the summary line names each field that
    changed (`NV_GAINSEL_1PX 37 → 20`). If the read-back fails, the Word shows "read failed".
  - A yellow bar beside the address marks registers changed here and not stored yet. A checked
    **Store (HS)**, **Recall (HR)**, **Reset chip**, or `RT` / `HR` typed in the terminal
    clears it, because those reload the registers.
  - The page asks first before writing:
    - a communication field (NV_COMM_CRC, NV_COMM_SEL, NV_COMM_I2C_ADDR, NV_PHY_MISO_CONFIG),
      every time, because the page may then lose the part until a reset;
    - the factory trim 0x01 to 0x1D, once per visit.
- **NVRAM CRC-16** at 0x38: the summary line compares it with the page's own calculation. The
  datasheet does not give the bit order, so a mismatch may only mean the page's calculation is
  wrong. With NV_NVRAM_CRC_DIS = 0xD (register 0x27) the part does not check it, and the line
  says so.
- **Export** (after a Read all): **CSV**, a spreadsheet that **Import CSV…** reads back, or
  **Text**, an aligned table for reading or a mail. Both carry the time of the read, the bus and
  the board.
- **Recall (HR)** reloads the registers from NVRAM and reads the table again.
- **Store (HS)** writes *all* registers into NVRAM permanently. It asks first, then:
  1. reads every register (it stops if one fails);
  2. unlocks, stores, waits for the store to finish (12 ms typical; the page allows 15 ms)
     and locks again;
  3. reads the warning and error flags, then **checks the result**: it recalls the NVRAM (HR)
     and compares.

  "Stored and checked" means the NVRAM holds them; the line also shows 0x38 before and after.
  "Store did NOT take" names the registers that came back old, and the page writes the working
  copy back (it says so if that fails too).
- **VDD / INPUT**: the part's VDD channel measures either the supply or the voltage on the
  MS_A0_A1 pin (register 0x25 bit 14), set with **Channel measures**. Measuring the pin needs
  **Pin NV_COMM_SEL to this bus** first. Both are register writes, undone by a reset or a
  recall. Read the result on the Measurement tab by ticking **VDD / INPUT**, which is then
  called INPUT.
- **Import CSV…** loads a configuration into the registers.
  - It reads a CSV exported here, the same file saved again by Excel (`;` separators
    included), or a plain `address,value` list.
  - It reads the part first, lists the fields that would change and asks before writing.
  - Written: the gains (0x00), the settings 0x1E to 0x27 and the free words 0x32 to 0x37.
  - Not written: 0x28 to 0x31, the CRC at 0x38, and the communication fields (they decide how
    the page reaches the part; edit them in the table if you mean it).
  - **Factory trim** (0x01 to 0x1D) is calibrated per part. It is only written when you tick
    **Also restore the factory trim 0x01–0x1D** *and* the file was made on this same part
    (checked through the traceability words 0x2F to 0x31).
  - The import changes the registers only: **Store (HS)** makes it permanent, **Recall (HR)**
    or a reset undoes it.
- To keep a configuration: set it up, **Read all**, **Export** → **CSV**. To apply it to
  another board: **Import CSV…**, check the list, then **Store (HS)** if it should stay.

### Changing the bus (NV_COMM_SEL)

NV_COMM_SEL (register 0x23, bits 13:12) decides which bus the part speaks. Changing it
permanently is a two-bus job. The new value is written on the bus the part speaks now, but the
**Store (HS)** has to go out on the bus it speaks afterwards. On the DVK that means swapping
cables in between, without the part ever losing power.

| NV_COMM_SEL | The part speaks | I²C address |
|---|---|---|
| `00` or `11`: auto (factory) | what the MS_A0_A1 pin selects when the part starts: SPI with the SPI cable plugged in, I²C without it | from the pin: **0x13** on the DVK |
| `01`: SPI only | SPI, whatever the pin | – |
| `10`: I²C only | I²C, whatever the pin | from NV_COMM_I2C_ADDR (register 0x1E): **0x12** factory |

**What the part does.** Seen on a DVK in December 2026:
- **A write to NV_COMM_SEL takes effect at once.** The write itself is still answered on the
  old bus. Every command after it must use the new bus, so the page's read-back after the write
  fails. That is expected.
- **Auto only chooses at start-up.** Switched to auto while running, the part did not answer on
  I²C, even with the SPI cable out. It answered on SPI once the SPI cable was back in.
- **Forced I²C answers at 0x12**, not 0x13: in that mode the address comes from the register,
  not from the pin.
- **An unstored change survives:**
  - plugging or unplugging a cable, as long as the other cable still powers the part;
  - **Disconnect** and **Connect** in the page.
- **An unstored change is lost** (harmlessly: the registers reload from NVRAM and the part
  comes back as stored) with:
  - **Reset chip**;
  - **Recall (HR)**;
  - unplugging the board's USB;
  - **Off** in the Supply card, when only the SPI cable powers the part.
- **I²C does not work while the SPI cable is plugged in**, so every I²C step below is done
  with the SPI cable out. The I²C cable powers the part all the time: plug it in *before* you
  unplug the SPI cable.

**How to switch buses in the page.** The **Bus** choice is only in the connection form, which
shows while the page is disconnected:
1. Open **Connection**, press **Disconnect**.
2. Choose the **Bus**, and for I²C the **address**.
3. Press **Open Serial Port**.

Not sure of the I²C address? Connect anyway, then use **Scan 0x10–0x13** on the **I²C bus** card
and **Use** on the address that answers.

**How to write NV_COMM_SEL.**
- **On the NVRAM tab:**
  1. Press **Read all**.
  2. In register **0x23**, type the new **Value** of NV_COMM_SEL (`0b10`, `0b01` or `0`) and
     press Enter.
  3. Confirm the warning. Only that field changes; the rest of 0x23 is kept.
- **In the terminal:**
  1. Run `RR 0x23`.
  2. Unlock (the builder's **Keys: Unlock**).
  3. Send `WR 0x23 <word>` with bits 13:12 changed. Where 0x23 reads `0x4FFF`, the word is
     `0x6FFF` for I²C only, `0x5FFF` for SPI only and `0x4FFF` for auto.

Do not use **Pin NV_COMM_SEL to this bus** for this. It pins the bus you are connected on, which
is the opposite of what is wanted here.

#### Auto → I²C only

1. Plug in both cables and connect over **SPI · cable connection**.
2. Set NV_COMM_SEL to `0b10` (word `0x6FFF`). The read-back fails: the part already speaks
   I²C.
3. **Unplug the SPI cable.** Leave the USB and the I²C cable in.
4. **Disconnect**, then connect over **I²C · cable connection** at **0x12** (or scan).
5. NVRAM tab: **Read all**. Register 0x23 must show NV_COMM_SEL = 2.
6. **Store (HS)**. From now on the part starts in I²C at 0x12, and SPI no longer reaches it.

#### I²C only → auto

1. Connect over **I²C · cable connection** at **0x12**, with only the I²C cable.
2. Set NV_COMM_SEL to `0` (word `0x4FFF`). The part stops answering on I²C.
3. **Plug in the SPI cable.** Leave the USB and the I²C cable in.
4. **Disconnect**, then connect over **SPI · cable connection**.
5. NVRAM tab: **Read all**. Register 0x23 must show NV_COMM_SEL = 0.
6. **Store (HS)**. From now on the cables decide again: the SPI cable plugged in gives SPI,
   without it the part starts in I²C at 0x13.

#### I²C only → SPI only (not tried on a part yet)

The same pattern: set `0b01` (word `0x5FFF`) over I²C at 0x12, plug in the SPI cable, connect
over SPI, check 0x23, **Store (HS)**.

**If something goes wrong:**
- **The part answers on neither bus:** unplug and replug the board's USB. The part restarts
  with what is stored, so you can start again.
- **Leftover errors:** after a switch, the errors register (0x41) can show CE_CRC, CE_INVALID
  and BUS_ERROR. Those come from the commands the part received on the old bus. **Read flags**
  clears them.
- **Only one NVRAM change at a time:** **Store (HS)** stores *all* registers. Do the bus change
  on its own, after a fresh start or a **Read all** that shows no other unsaved change (no
  yellow bars).

## Magnet tab

The tab's bar picks the magnet on the DVK (**Magnet**, and **Turns in** for the off-axis
holder). The magnet decides which views are offered:

| Magnet | Views |
|---|---|
| 0 · Joystick with push | **Joystick**, **Angle** |
| 1 · 2-pole magnet knob with push | **Angle** |
| 2 · Linear slider | **Position** |
| 3 · Off-axis magnet holder | **Angle** |

- **Angle** works with every magnet except the slider, which only needs its position.
  **Joystick** needs the joystick and **Position** the slider; the bar says so when the picked
  magnet has no such view.
- Picking a magnet opens the view last used with it, or its first view. The magnet, the plane
  and the view are remembered in this browser.
- **Turns in** (off-axis holder only): XZ when the magnet sits along the chip's X, YZ along Y. It
  must match how the magnet is mounted, and the page cannot see that: pick it right. The
  slider always slides along Y, so its field always turns in YZ.
- The page cannot see which magnet is on the DVK either. With the wrong pick the angles are
  wrong.
- **Two measuring loops.** The Joystick and Angle views share one loop, so it keeps running
  when you switch between them. The Position view runs the Measurement tab's loop. Only one
  loop runs at a time: **Start** in one stops the other.

### Joystick view

![The Joystick view running (simulation)](resources/help/magnet-joystick.jpg)

- **Start** reads three measurements per frame: the four pixels and the gradients X02, Z02, Y13
  and Z13. It uses the gains the part holds. Some parts power up with GAINSEL_2PX = 0, which
  leaves the gradients near zero: set it on the NVRAM tab (0x00) if the SFI side shows "no
  magnet".
- Two radars: **1-pixel · stray-sensitive** (red, the four-pixel average field) and **2-pixel ·
  stray field immune** (green, the chip's gradients). The centre is the zero; 60° of tilt
  reaches the rim. Above each radar: the field strength, α, β and the tilt.
- **Zero Position** takes the current α and β as the centre. Release the stick first. The zero
  is kept until you reload the page.
- **Calibration Tuning** opens **Calibration Config**: **Pixel pitch (mm)**, the **Differential
  angle formula** (Normal or Enhanced) and k1, k2, o11 to o22, remembered in this browser.
  **Reset Defaults** puts them back (k = 1, o = 0, Enhanced, 1 mm).
- The table under the radars shows the signals in counts and display units, and **Press**.
  Press shows how far |∇B| (all four gradients) has risen above its value at **Zero Position**.
  It reads **PUSHED** past the SFI **Push at** value of the Angle view (5 mT/mm to start), and
  **Zero first** before any zero.
- All values are smoothed a little from frame to frame (35 % per frame toward the new value).
- **Display scale.** Here and in the Angle view, mT/mm is counts / (20 × pixel pitch): 20 counts
  per mT/mm at the default 1 mm. The Measurement tab uses the datasheet's 120, so the same
  gradient reads 6× higher here. The angles do not depend on this scale; the limits do ("no
  magnet" below 2 mT or 1 mT/mm, Press, Push).
- The radars keep the voxdale demo's mapping: tilt = deflection × 1.5, so the rim (60°) is
  reached at 40° of real deflection. The Angle view shows real degrees.

### Angle view

![The Angle view with the joystick (simulation)](resources/help/magnet-angle-joystick.jpg)

The magnet's angle two ways, Legacy and SFI side by side, with the formulas of the table above.
It is the same loop as the Joystick view: **Start**, **Stop** and **Zero Position** in either
view drive it. Each card's heading shows the formula in use.

**Joystick** (magnet 0):

- **Numbers** (left Legacy, right SFI): **X** from α and **Y** from β, as the deflection from the
  zero in real degrees: X = −(α − zero α), Y = −(β − zero β), wrapped to ±180°. Below: the raw
  α, β and the field strength. At rest atan2 gives about 90°, which is why the numbers are
  measured from the zero.
- **Pad** (middle): both sticks on one disc, ● Legacy (red) and ■ SFI (green), with a faint
  trail of the last 30 frames. **Scale** sets the rim (±15° to ±90°, default ±60°). A point
  beyond the rim is drawn hollow on the rim. With no stray field the two points sit together;
  a stray field moves the Legacy point and not the SFI one.
- **Angle over time**: X and Y of both. Legacy X solid, Legacy Y dashed, SFI X dotted, SFI Y
  long dash. **Fixed scale** uses the pad's scale.

![The Angle view with the 2-pole knob (simulation)](resources/help/magnet-angle-knob.jpg)

**Knob, off-axis holder** (magnets 1 and 3): one angle per side.

- The big number is the angle from the zero, wrapped to ±180°. Below it: the raw θ, the zero
  and the field strength the angle uses.
- The **dial**: 0° up, + anticlockwise as seen from above the chip, with a degree scale.
  - The **magnet** in the middle is a diametric disc, coloured as in the twist demo: **N** dark
    charcoal, **S** gold. Its N side points along the **SFI** angle, and the pointer from it reads
    that angle on the scale.
  - The ● **Legacy** angle is a red dot on the rim, so you can compare the two.
  - Both values are written on the side cards: Legacy on the left, SFI on the right.
- **Angle over time**: Legacy θ solid, SFI θ dashed. **Fixed scale** is ±180°.

**For every magnet:**

- **Zero Position** takes the angles now as the zero, per magnet (and plane), until you reload
  the page. Before any zero the knob and off-axis angles are raw. For the joystick it is
  the same zero as the Joystick view's.
- **Push** (joystick and knob): **Zero Position** here, with the magnet at rest, also records the
  field strength at rest. The card then says **Pushed** when the strength rises by the **Push
  at** amount. The Legacy side uses |B| (all three axes).
  - **Joystick, SFI side:** |∇B| of all four gradients (X02, Z02, Y13, Z13). Tilting the stick
    only shifts the field between these channels, while a push raises all of them. Z02 and Z13
    alone also change with tilt, so a tilted stick would read as pushed. The joystick's Zero
    Position is the same in both views, so either one records the rest.
  - **Knob, SFI side:** √(Z02² + Z13²), which stays the same as the knob turns. Its dial says
    "pushed" under the magnet and rings it in white. For the knob, zero here.

  The starting values (+6 mT, +5 mT/mm) are guesses: check them on the bench. They are
  remembered in this browser.
- **Push gauge** (joystick and knob): the small bar beside the pad. It has one column per side,
  Legacy (red, left) and SFI (green, right). Each column fills by how far its strength has
  risen above rest. The white line is the **Push at** threshold, two-thirds up, and a full
  column is 1.5 times the threshold. Past the line the bar gets a white outline and reads
  **Pushed**. It stays empty until **Zero Position** has recorded the rest.
- **No magnet**: the field is too weak for an angle. **Clipped**: a channel used is at full
  scale (±2047), so that angle is wrong; raise the magnet or lower the gain.
- Plot controls as on the Measurement tab: **Keep** (100 to 1000 frames), **Pause**, **Clear**,
  click a name to hide its line, **Export CSV** (all kept frames, hidden lines included).

### Position view

Where the magnet is along the DVK's slider, in mm or in % of the travel.

![The Position view before calibration, with the Calibrate panel open (simulation)](resources/help/position-calibrate.jpg)

**Why the field angle.** A magnet sliding over the chip makes X rise and then fall again, so X
alone cannot tell where the magnet is. The field angle atan2(X, Z) keeps rising: 0° with the
magnet on top, 90° where Z crosses zero, and more beyond. It is a ratio, so the magnet's strength
and the temperature cancel out. The view uses one pixel's angle (or the average of the selected
pixels, with **Pixel**): atan2(Y, Z), since the slide runs along Y.

**Running.**

- The bar runs the Measurement tab's loop with its command and interval. **Start** also selects
  the pixel's X, Y, Z if they are not selected; **Select X, Y, Z of pixel N** does only that.
  It needs the Melexis IO (SCPI) connection.
- The status line on the right shows the loop's state and channels.

**Calibrate** (the panel opens by itself until the slide is calibrated):

1. **Magnet over the chip: Set zero here** sets the polarity (which pole faces the chip). It
   refuses unless the field points mostly along Z. The polarity is also found by itself the first
   time the magnet passes over the chip.
2. **Record end A** and **Record end B**, with the magnet held still against each stop. Each takes
   the mean of the last samples (about 0.4 s), and is refused if a channel clipped. **Forget
   ends** clears them.
3. **Travel between the stops** in mm, if you know it: the position is then in mm from end A.
   Leave it empty and the position is in **% of the travel** (0 at A, 100 at B).

The two ends are enough: the page fits the dipole formula `tan α = 3·x·h / (2h² − x²)` (a small
magnet at height h) through them and says where the chip sits on the slide and, with the
travel, the magnet's height.

**Extra points** (optional, under the panel) are positions you know, typed in mm from end A
(**Known position from end A**, **Record point**). They need the travel. With them the fit text
gives the error, and a second estimate appears: **table**, straight lines between the points. A
large magnet close to the chip follows the formula less well than the table. The calibration's
**Export CSV** (in this box) saves the ends, the points and the fit.

![The Position view calibrated, with the magnet moving (simulation)](resources/help/position.jpg)

**Reading it.**

- **Big number**: the position from end A. Before calibration it is the field angle. Below it is
  the field angle β (Y-Z) and |B|. With extra
  points, the dipole and table values are shown too.
- **The slide**: end A to end B to scale, with the travel's ticks in mm (or %).
  - The **A** and **B** stops light up as you record them.
  - The **magnet** rides on the rail, drawn in cross-section (gold pole on top, charcoal below),
    with its position written above it. It glides between
    samples rather than jumping.
  - A thin line with a caret runs from the magnet's **centre** down to the ruler. That centre
    is the point whose position is shown, so you can read it against the ticks.
  - The **chip** sits under the rail where the fit puts it.
  - The **table** estimate is a hollow diamond (only with extra points).
- **Beyond end A/B**: more than 2 % past a stop. The value is extrapolated, the magnet is drawn
  hollow at the stop, and its label says "beyond".
- **Clipped**: a channel is at full scale (±2047), so the angle is wrong. Raise the magnet or
  lower GAINSEL_1PX.
- **Position over time**: one line per estimate (field angle before calibration). **Whole
  travel** (on by default) fixes the scale to A–B. With it off, the scale follows the data but
  never zooms in closer than a tenth of the travel.

The calibration is remembered in this browser. Turning the magnet over changes the polarity:
**Set zero here** with the magnet over the chip, then record the ends again. A travel that takes
the field angle past ±180° is not supported.

## Serial terminal

![The terminal with the WR command builder open (simulation)](resources/help/terminal.png)

**Help → Terminal**, or **Ctrl+`** anywhere in the page, opens a drawer at the bottom. **✕**, or
Esc in the input, closes it. The help can be closed again; the terminal stays open. The help in
its own window has no **Terminal** button: use **Ctrl+`** in the page.

- Type an SCPI command and press Enter (or **Send**). The reply and the board's prompt (`(OK)>`
  or an error) appear in the log. Up/Down recalls earlier commands, also from earlier visits.
- The quick buttons send `*IDN?`, `:VDD?` and `:I2C:INFO`.
- **MLX90396 row**: the ten chip commands. They need the Melexis IO with the bus up.
  - `SM`, `SB`, `SWOC`, `RM`, `RR` and `WR` show their arguments in small type and open the
    **command builder**. `EX`, `HR`, `HS` and `RT` send at once.
  - The page adds the CRC (when CRC is on) and the I²C framing, sends the command, and writes
    the decoded reply in the log: the status byte, CRC ok or wrong, and the values.
  - **Help** lists the syntax in the log.
  - Chip commands are refused while a measurement, a scan, an NVRAM read or the Magnet loop
    runs: stop it first.
- **Command builder**: fields for the command's arguments. Channel boxes for `SM`, `SB` and
  `SWOC` (more than six sets MI6, and the builder says so), **T (temperature first)** for `RM`,
  a register list (with field names) for `RR` and `WR`, and a value for `WR`. Beside them: the
  line it makes, which you could type yourself, and the bytes on the bus with this connection's
  CRC. A bad value says why and turns **Send** off. **✕** closes the builder.
  - **Keys: Unlock / Lock** beside the `WR` fields send the two standard key writes, one after
    the other: `WR 0x43 0x9952` then `WR 0x44 0x84DE`, and `0x0000` to both to lock.
- **Typing chip commands**:
  - `SM X0 Y0 Z0` (or a 20-bit mask, `SM 0xE0000`), `SB …`, `SWOC …`: start a single, burst or
    wake-up-on-change measurement. `VDD` counts as a channel.
  - `RM` reads the channels of the last start (before any, the Measurement tab's). `RM T` adds
    the temperature, in °C. `RM X0 Y0` reads other channels.
  - `RR 0x25` reads a register and splits it into its fields. 0x41 and 0x42 are shown as flag
    names; reading them clears them.
  - `WR 0x25 0x4000` writes a register. NVRAM registers take the write only after the keys
    (above). Nothing is read back: check with `RR`.
  - `EX` exits to READY (`EX idle`, `EX sleep`). `HR` recalls the NVRAM and `RT` resets; after
    either, the NVRAM tab reads its table again. Over I²C `RT` shows "sent, no reply" (the part
    is restarting); the terminal then reads the flags and says whether **RST** is set, which
    means the reset took.
  - `HS` stores the registers in NVRAM **permanently** and asks first. It also needs the keys.
    The NVRAM tab's **Store (HS)** does all of that and checks the result.
  - Numbers can be `0x25`, `25h` or decimal, in upper or lower case; spaces or commas separate.
- Your commands queue with the page's own, so a command typed during a measurement waits its
  turn. It still runs **between** the page's commands, so a command that changes the bus or the
  part (`:SPI:Init`, `:VDD:OFF`) affects whatever is running: stop it first.
- **MOSI / MISO** (on by default) shows one line per chip command: the bus, the command, the
  bytes sent (MOSI, with the CRC) and the reply (MISO, status first), for example
  `SPI RR   MOSI 50 22 DB  ·  MISO 00 40 00 02`. Over I²C the line also carries the address and
  the MOSI starts with the 0x80 command register.
- **SCPI traffic** also shows the board commands the page sends itself (about three per chip
  command on SPI). Messages from the page, such as the connection test, are always shown.
- **Save** writes the whole kept log to a text file, with a millisecond time stamp per line,
  hidden lines included. **Clear** empties the log, the kept part too.
- The log shows the last 1000 lines and keeps the last 20000 for **Save**.
- `:VDD:5V` asks first: the part's absolute maximum is 4.0 V.

## Offline copy

**Download for offline use** on the **Triaxis** page (the **Triaxis** link at the top left)
saves the whole Triaxis section as one .zip: this page, the other MLX90396 pages and the Triaxis
menu, each as one HTML file with its help, pictures and styles inside.

- Unzip it (right-click, **Extract All**) and open **index.html** in the **Triaxis-offline**
  folder, in **Chrome or Edge**. It needs no server and connects to the board as usual. Opening
  it straight from inside the zip does not work: the links between the pages need the extracted
  folder.
- It is a snapshot: it does not update itself. Download a new copy for changes. The build date
  is in each file's first lines.
- Its settings are kept apart from the online page's.
- It uses the computer's own fonts, and its help has no **Open in new window**.

## If the port will not open

"Failed to open the serial port" almost always means another program holds it. Close the
Arduino IDE Serial Monitor or any other serial tool, or unplug and replug the board.

## Links to a tab

A link ending in `#measure`, `#nvram` or `#magnet` opens that tab. `#position`, `#joystick` (or
`#calib`) and `#angles` open the Magnet tab at that view, when the picked magnet offers it.
Without one, the page opens the tab used last.
