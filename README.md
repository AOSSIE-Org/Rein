<img width="1915" height="718" alt="Rein remote desktop banner showing desktop host and mobile browser client" src="https://github.com/user-attachments/assets/f1560464-bd32-455b-b5a5-a8bfdb76e1f4" />

# What's Rein

Rein is a **cross-platform remote desktop tool** with a browser-based client for both **touchscreen** and non-touch devices. The desktop server runs on supported host platforms, while clients connect through a web browser over your local network without installing separate client applications.

Rein provides screen mirroring, mouse and keyboard control, touch gestures, a virtual gamepad, clipboard copy and paste, and file sharing through a browser-based interface.

## Platform Support

Rein supports Windows and Linux as host operating systems. Clients can connect through compatible web browsers without installing a separate application.

## Features

Rein runs on a host computer and lets other devices on the same local
network view and control its desktop through a browser. You can use a
phone as a wireless trackpad or keyboard, view the desktop from another
computer, or use the on-screen gamepad for supported games. Connected
clients share the host's existing desktop session.

### Screen mirroring and audio

- **Desktop streaming:** View and control the host's existing desktop
  through a browser. Rein uses GStreamer for screen capture and H.264
  encoding, and WebRTC to deliver video to connected clients. Capture
  support includes Windows (DXGI) and Linux (X11 or PipeWire/XDG Desktop
  Portal on Wayland).
- **Stream settings:** Choose Performance, Balanced, or Quality and set
  a target of 24, 30, 60, or 120 FPS, or leave the frame rate unlimited.
  These options are available in the host settings.
- **Viewing controls:** Show or hide the mirrored view, enter full-screen
  mode, and mute or unmute playback without disabling remote input.
- **Host audio:** On Windows and Linux, Rein can stream desktop audio
  alongside video using Opus. Browser playback initially starts muted
  because of autoplay restrictions.

> [!NOTE]
> Rein currently mirrors the host's existing desktop. An independent
> workspace or extended-desktop mode is
> [proposed in #462](https://github.com/AOSSIE-Org/Rein/issues/462),
> but is not available as a current feature.

### Mouse, touch, and keyboard

- **Trackpad and direct touch:** Move the pointer with relative trackpad
  gestures or tap the mirrored screen to click at a specific position.
  A desktop mouse can also be used with pointer lock.
- **Touch gestures:** Tap with one, two, or three fingers for left,
  right, or middle click; use two fingers to scroll, pinch to zoom,
  or double-tap and drag. A separate scroll mode supports one-finger
  scrolling. Pointer sensitivity and scroll direction can be adjusted.
- **Keyboard input:** Type using a mobile on-screen keyboard, including
  IME composition, or use a physical keyboard from a desktop browser.
  The on-screen key dock includes sticky modifiers for shortcuts,
  navigation keys, F1–F12, and media controls.

### Virtual gamepad

- **On-screen controls:** Use two analog sticks with stick clicks, a
  D-pad, face buttons, shoulder buttons, triggers, and Start/Select.
- **Adjustable layout:** Move and resize control groups to suit your
  device. Layout preferences are saved in the browser.
- **Host support:** Windows virtual Xbox 360 controller input requires
  ViGEmBus. Linux virtual joystick input requires access to
  `/dev/uinput`.

### Clipboard and file sharing

- **Clipboard text:** Copy text from the host clipboard to the browser's
  clipboard, or paste text from the client clipboard into the host.
  Client-to-host clipboard reading depends on browser permissions and
  a secure context. If reading is unavailable, the Paste button uses
  the host's existing clipboard rather than transferring client text.
- **Shared files:** Browse the host's configured shared directory,
  upload files with a picker or drag-and-drop (up to 512 MB per file),
  and download files to the client. The file list updates when files
  are added or removed. Uploaded files remain until removed manually.

### Connecting and personalizing Rein

- **Browser pairing:** Install Rein on the host, then connect a phone,
  tablet, or computer on the same local network without installing a
  separate client. The host settings show a QR code and connection link
  containing an access token; multiple clients can connect to the same
  host desktop.
- **Client settings:** Choose from eight light and dark themes, adjust
  pointer sensitivity and scroll direction, customize the gamepad,
  and control audio, mirror visibility, and Keep Awake. Screen wake lock
  depends on browser support.
- **Host settings:** Change the server port, shared directory, stream
  quality, and frame-rate limit. Some changes require a host restart.

For installation requirements and connection steps, see
[Development Setup](#development-setup),
[Prerequisites: GStreamer](#prerequisites-gstreamer), and
[Connecting a Client](#connecting-a-client).

### Diagnostics and troubleshooting

Rein's `/debug` page shows session and connection status,
network throughput and latency charts, and server/client logs with
filtering and copying tools. You can also consult the
[architecture documentation](https://github.com/AOSSIE-Org/Rein/wiki)
for more detail about the host, browser client, and streaming system.

## Technical Overview

Rein separates the browser-based client from the host-side services. The host manages screen capture, remote input, and connections, while connected browsers provide the interface for viewing and controlling the desktop.

Multiple clients can connect to the same host and interact with its existing desktop session.

## Input

Rein supports multiple forms of remote input, including:

<div align="center">

<table>
<tr>
<td align="center" ><img width="180" height="139" alt="Trackpad interface showing touch gesture area and quick action controls" src="https://github.com/user-attachments/assets/1f74a40d-69de-45d7-a878-335c18fa2774" /></td>
<td align="center"><img width="180" height="139" alt="Keyboard and mouse input options with physical and on-screen controls" src="https://github.com/user-attachments/assets/6c9e0c38-3544-42c1-885e-b77354a6246e" /></td>
<td align="center"><img width="180" height="139" alt="Direct touch screen interaction mapping taps to desktop coordinates" src="https://github.com/user-attachments/assets/477eeaa6-22ce-4fa8-90d1-8d5e58ddeabb" /></td>
<td align="center"><img width="180" height="139" alt="Customizable virtual gamepad with dual analog sticks and buttons" src="https://github.com/user-attachments/assets/a332ac8e-89bd-4fed-977b-c13ef2c96b05" /></td>
</tr>
<tr>
<td>Pointer movement, scrolling and gestures.</td>
<td>Physical keyboard and mouse as input.</td>
<td>Physical Touchscreen as input.</td>
<td>Virtual Gamepad for supported applications.</td>
</tr>
</table>

</div>

Rein includes a **cross-platform input injection library** for system-level keyboard and mouse input across supported operating systems. This addresses limitations in the Node.js ecosystem, particularly the lack of reliable input injection support on **Wayland**.

### WebRTC

Rein uses **WebRTC** for real-time communication instead of implementing a custom UDP-based communication protocol. Using WebRTC provides an established, battle-tested real-time communication stack for transporting media and real-time data while avoiding the need to maintain a custom networking protocol.

## Tech Stack

<div align="center">
<img src="https://github.com/user-attachments/assets/34d99ea7-b9ac-40b3-b32a-c758a376cc1f" height="55" alt="TanStack" />
&nbsp;&nbsp;&nbsp;&nbsp;
<img src="https://github.com/user-attachments/assets/6b3cdab3-8ebe-41ae-92ed-5c987111640c" height="55" alt="TypeScript" />
&nbsp;&nbsp;&nbsp;&nbsp;
<img src="https://github.com/user-attachments/assets/8e0dcc83-c6eb-4235-a9ea-d41580d3020a" height="55" alt="WebRTC" />
&nbsp;&nbsp;&nbsp;&nbsp;
<img src="https://github.com/user-attachments/assets/88de3842-b480-4cbe-b985-8521ba134e27" height="55" alt="GStreamer" />
</div>

## Development Setup

> [!NOTE]
> **For Linux**
>
> Rein uses a virtual input device (`/dev/uinput`) for keyboard and mouse injection.
>
> On Wayland, screen capture requires a working PipeWire + XDG Desktop Portal setup (typically provided by your desktop environment). GStreamer also needs its PipeWire plugin installed — see Prerequisites: GStreamer for the package name for your distribution.
>
> Your user must also have permission to access `/dev/uinput`. A recommended setup is:
>
> ```bash
> sudo groupadd -f uinput
>
> sudo tee /etc/udev/rules.d/99-rein.rules <<EOF
> KERNEL=="uinput", MODE="0660", GROUP="uinput"
> EOF
>
> sudo usermod -aG uinput $USER
>
> sudo udevadm control --reload-rules
> sudo udevadm trigger
> ```
>
> Log out and back in after running the commands above.
>
> You can verify access with:
>



> ```bash
> ls -l /dev/uinput
> ```
>
> which should show:
>
> ```text
> crw-rw---- 1 root uinput ... /dev/uinput
> ```
>
> Additionally, install the [Linux system dependencies](#linux-system-dependencies) for your distribution.
>
> **For Windows (Virtual Gamepad)**
>
> Virtual gamepad emulation requires the [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) kernel driver installed on the host machine. If ViGEmBus is not installed, virtual controller input injection will be disabled. See [Prerequisites: ViGEmBus](#prerequisites-vigembus-windows) for install steps.

### Prerequisites: GStreamer

Rein relies on a **system-installed GStreamer** for screen capture and streaming. Install the required packages before running the project.

> GStreamer **1.0** with the `good`, `bad`, and `ugly` plugin sets is required. The `gst-launch-1.0` binary must be available on your `PATH`.

**Linux (Debian / Ubuntu)**

```bash
sudo apt-get install -y \
  gstreamer1.0-tools \
  gstreamer1.0-plugins-base \
  gstreamer1.0-plugins-good \
  gstreamer1.0-plugins-bad \
  gstreamer1.0-plugins-ugly \
  gstreamer1.0-libav \
  gstreamer1.0-pipewire
```

**Linux (Arch / Manjaro)**

```bash
sudo pacman -S --needed \
  gstreamer \
  gst-plugins-base \
  gst-plugins-good \
  gst-plugins-bad \
  gst-plugins-ugly \
  gst-libav \
  gst-plugin-pipewire
```

**Linux (Fedora / RHEL)**

The `x264enc` encoder comes from [RPM Fusion](https://rpmfusion.org/Configuration), so enable that repository first. On Fedora:

```bash
sudo dnf install -y https://mirrors.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm
```

On RHEL, follow the RPM Fusion page linked above. Then install the packages:

```bash
sudo dnf install -y \
  gstreamer1 \
  gstreamer1-plugins-base \
  gstreamer1-plugins-good \
  gstreamer1-plugins-bad-free \
  gstreamer1-plugins-ugly \
  gstreamer1-libav \
  pipewire-gstreamer
```

**Linux (NixOS)**

Add the following to your `shell.nix` or `devShell`:

```nix
gst_all_1.gstreamer
gst_all_1.gst-plugins-base
gst_all_1.gst-plugins-good
gst_all_1.gst-plugins-bad
gst_all_1.gst-plugins-ugly
gst_all_1.gst-libav
pipewire
```

Or use the development shell described in [Linux system dependencies](#linux-system-dependencies).

**Windows**

1. Download the **MSVC x86_64** installer from the [GStreamer download page](https://gstreamer.freedesktop.org/download/). Since 1.28 it is a single `.exe` that replaces the separate runtime and development installers.
2. Run it and keep the preselected install type. If you choose **Custom** instead, include the GPL-restricted codecs, which provide the `x264enc` encoder that Rein needs.
3. Add the `bin` folder of your install to your `PATH` (search Windows for "Edit environment variables for your account"). The default folder depends on how you installed:
   - All users: `C:\Program Files\gstreamer\1.0\msvc_x86_64\bin`
   - Current user only: `%LOCALAPPDATA%\Programs\gstreamer\1.0\msvc_x86_64\bin`
4. Open a **new** terminal and verify the installation and the encoder. The second command fails if `x264enc` is missing:

```bash
gst-launch-1.0 --version
gst-inspect-1.0 x264enc
```

### Prerequisites: ViGEmBus (Windows)

The virtual gamepad needs the ViGEmBus driver. You can skip this if you don't use the gamepad.

1. Download `ViGEmBus_1.22.0_x64_x86_arm64.exe` from the [ViGEmBus releases page](https://github.com/nefarius/ViGEmBus/releases).
2. Run the installer and approve the administrator prompt.
3. Restart Rein if it is already running.

> ViGEmBus has been retired by its author. 1.22.0 is the final release.

### Linux system dependencies

These are in addition to GStreamer. They cover audio device detection (`pactl`), clipboard sync (`wl-clipboard` or `xclip`) and the libraries used by the Electron app and AppImage.

**Debian / Ubuntu** (on releases older than Ubuntu 24.04 or Debian 13, drop the `t64` suffix)

```bash
sudo apt-get install -y \
  git pulseaudio-utils wl-clipboard xclip \
  libgtk-3-0t64 libnss3 libnspr4 libasound2t64 libgbm1 libgl1 libegl1 \
  libdbus-1-3 libfuse2t64 libxtst6 libx11-6 libxext6
```

**Fedora / RHEL**

```bash
sudo dnf install -y \
  git pulseaudio-utils wl-clipboard xclip \
  gtk3 nss nspr alsa-lib mesa-libgbm libglvnd \
  dbus-libs fuse-libs libXtst libX11 libXext
```

**Arch / Manjaro**

```bash
sudo pacman -S --needed \
  git libpulse wl-clipboard xclip \
  gtk3 nss nspr alsa-lib mesa libglvnd \
  dbus fuse2 libxtst libx11 libxext
```

**NixOS:** use the development shell from [`flake.nix`](flake.nix). It provides the libraries and `pactl`, but no clipboard tool. From the repository folder, first run the command for your desktop session to add one:

```bash
# Wayland
nix --extra-experimental-features "nix-command flakes" shell nixpkgs#wl-clipboard
```

```bash
# X11
nix --extra-experimental-features "nix-command flakes" shell nixpkgs#xclip
```

Then enter the development shell:

```bash
nix --extra-experimental-features "nix-command flakes" develop
```

To package and launch the desktop app, run this inside that shell:

```bash
npm install
npm run build
npm run dist
ls -t ./dist/*.AppImage   # newest build is listed first
appimage-run ./dist/<filename>.AppImage   # use the newest filename from the list
```

### Quick Start

You need [Node.js](https://nodejs.org/) v22.12.0 or later (required by the project dependencies) and npm (comes with Node.js). Contributors are expected to have access to both Windows and Linux (on bare metal or in a VM) for cross-platform validation.

1. Clone the repository and change into it (install [Git](https://git-scm.com/downloads) first if needed):

   ```bash
   git clone https://github.com/AOSSIE-Org/Rein.git
   cd Rein
   ```

2. Install GStreamer for your platform (see [Prerequisites: GStreamer](#prerequisites-gstreamer) above).

3. Install the platform extras: [ViGEmBus](#prerequisites-vigembus-windows) on Windows (for the gamepad), or the [system dependencies](#linux-system-dependencies) and [`/dev/uinput` access](#development-setup) on Linux. On NixOS, logging out closes both shells, so after logging back in, return to the repository folder and [enter them again](#linux-system-dependencies) before continuing.

4. Install Node.js dependencies:

   ```bash
   npm install
   ```

5. Start the development server:

   ```bash
   npm run dev
   ```

6. Open the local application:

   ```text
   http://localhost:3000
   ```

## Connecting a Client

### 1. Configure the Firewall

Ensure the host allows incoming connections on:

* **3000/TCP** — Frontend, HTTP API and SSE signaling
* **4000–4050/UDP** — WebRTC media and input channels

**Linux (UFW):**

```bash
sudo ufw allow 3000/tcp
sudo ufw allow 4000:4050/udp
```

**Linux (firewalld, e.g. Fedora / RHEL):**

Find the zone of the network interface your clients connect through. If the interface isn't listed, use the zone shown by `firewall-cmd --get-default-zone`:

```bash
firewall-cmd --get-active-zones
```

Then replace `<zone>` with that name:

```bash
sudo firewall-cmd --zone=<zone> --permanent --add-port=3000/tcp
sudo firewall-cmd --zone=<zone> --permanent --add-port=4000-4050/udp
sudo firewall-cmd --reload
```

**Windows** (run PowerShell as administrator):

```powershell
New-NetFirewallRule -DisplayName "Rein TCP 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "Rein UDP 4000-4050" -Direction Inbound -Protocol UDP -LocalPort 4000-4050 -Action Allow -Profile Private
```

These rules apply to networks marked **Private**. Check that your Wi-Fi or Ethernet network is set to Private in Windows network settings.

**NixOS:**

```nix
networking.firewall = {
  allowedTCPPorts = [ 3000 ];
  allowedUDPPortRanges = [
    { from = 4000; to = 4050; }
  ];
};
```

Port `5004/UDP` is an internal loopback relay between GStreamer and Rein and must not be exposed.

### 2. Connect Through a Browser

Connecting is as simple as scanning a QR code. On the PC running Rein, open the Settings page:

```text
http://localhost:3000/settings
```

You'll see a QR code there. Scan it with your phone (or copy the connection link shown there to any device on the same network), and the trackpad opens right in the browser.

The QR code carries a small access token that tells Rein this device is yours, so nobody else on your network can control your PC. That's also why opening the Rein address directly on a new device shows "Disconnected from host": scan the QR code first.

The client does not require a separate installation.

## Testing Rein on Virtual Machines

When testing Rein inside a Virtual Machine (VirtualBox), the VM must allow other devices on the network to access the server.

### Network Configuration

1. Open **VM Settings**.
2. Go to **Network**.
3. Change the adapter from **NAT → Bridged Adapter**.
4. Select your active **Wi-Fi or Ethernet interface**.

This allows devices on the same network to connect to the Rein server running inside the VM.

---

## Architecture

<img width="1280" height="946" alt="Rein application architecture and data flow diagram showing client browser, signalling server, WebRTC engine, and native drivers" src="https://github.com/user-attachments/assets/335632e6-de89-41fa-b9a7-fe222548e578" />

### At a Glance

* **Host / Application** - Runs Rein and coordinates the required services.
* **Server** - Handles client connections and communication with the host.
* **Client / Viewer** - Browser-based interface used to interact with the host.
* **GStreamer** - Handles screen capture and streaming.
* **Input Manager / Drivers** - Converts remote input into platform-specific system input.
* **WebRTC** - Provides real-time communication for input and media.
* **HTTP** - Used during connection setup and handshake.
* **File Transfer** - Handles file transfers and directory browsing between the client and host.

The architecture separates the browser-based client from the host-side services, allowing multiple clients to connect while keeping platform-specific functionality on the desktop server.

For a deeper look at the architecture, communication flow, WebRTC,
screen capture, input handling, and platform-specific implementation,
see the **[Rein Wiki](../../wiki)**.

---

## Contributing

Please read the [AOSSIE contribution guide](./CONTRIBUTING.md). Rein adds these rules:

**Platform scope:** Windows and Linux are the supported host platforms. Limit issues and pull requests to supported host platforms and the browser client.

### Tests and Code Style

Rein uses Vitest for tests and [Biome](https://biomejs.dev/) for formatting and linting. Before submitting a PR:

```bash
npm run test       # run tests
npm run typecheck  # type-check (tsc --noEmit)
npm run check      # format & lint
npm run check:fix  # auto-fix formatting & linting issues
```

- **Priority:** simplicity, modularity, and realtime behavior (i.e. failure over delay).
- Avoid hardcoded values.
- Maintain type safety; avoid `any` when possible.
- If your PR adds a new feature or behavior, add it to the functionality checklist in the PR template.

### Issue Assignment

- One contributor per issue, unless labeled `Open to All` or specified otherwise.
- Do not ask for assignment. If an issue has no PR activity for 2+ days, and you have the clarity to handle it, share your approach under the issue and begin.
- Authors can immediately start working on the issues they open.
- Avoid working on issues assigned to someone, even if they are inactive.
- Check for existing PRs before starting, as some PRs don't mention the related issue.
- Check pinned issues for issues needing immediate attention.
- Avoid working on issues labeled as "questions" unless there is a justified urgent need.
- Locked issues are mainly for GSoC, aiming for working prototypes before going ahead with a defined approach. Share the prototype/video in the Discord channel for feedback.
- Mark duplicate issues and PRs, and reference the original ones.

### AI Use

- Understand the project beyond what an LLM can provide. PR count matters less than real understanding. Do not let LLMs define the "how".
- Avoid LLM-suggested bounties.
- Be careful when addressing changes suggested by CodeRabbit, as they can be problematic.

We are looking for long-term maintainers, not just GSoC participants. Initiative and the ability to guide others matter.
