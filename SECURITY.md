# Security Policy

## Supported versions

| Version | Supported |
|---------|-----------|
| `main` (1.x) | ✅ |

## Reporting a vulnerability

Please **do not** open a public issue for security vulnerabilities.

Use GitHub's private vulnerability reporting:
**Security → Advisories → Report a vulnerability** on this repository
(`https://github.com/hamr-hub/xrsense/security/advisories/new`).

Please include:

- affected file/endpoint/script and version or commit;
- reproduction steps or a proof of concept;
- impact assessment and any suggested fix.

We aim to acknowledge reports within 7 days and provide a remediation plan
before any public disclosure. Please give us a reasonable window to ship a fix
before publishing details.

## Scope and known risk areas

- **SSH collector** (`backend/xrs/collectors/router_ssh.py`): uses Paramiko to
  execute read-only `iw` commands. Never hardcode credentials, keys or router
  hostnames in committed files; use SSH keys and environment/config files that
  are excluded by `.gitignore`.
- **Web API** (`backend/xrs/api.py`): designed for trusted LAN/localhost use.
  It has no authentication or TLS; do **not** expose it directly to the public
  Internet. Put it behind a reverse proxy with auth/TLS if remote access is
  required, and keep default binding on `127.0.0.1`.
- **Firmware installer** (`firmware/scripts/install_module.sh`,
  `rollback.sh`): modifies `/lib/modules/<kver>/mt7996e.ko` on the router and
  reboots it. Default is dry-run; `--apply` is required. Only run against
  devices you own or are authorized to administer, from a wired connection
  when possible. Keep `/root/xrs-backup/mt7996e.ko.orig` for rollback.
- **Kernel module patch**: based on an RFC patch set not merged upstream; it is
  provided as-is without warranty. Verify vermagic and checksums before
  installing and keep physical access to the device.
- **Privacy**: T0 collects associated-station MAC addresses and link
  statistics. Treat the SQLite database, recordings and exports as personal
  data; redact MAC/SSID/IP information before sharing logs or screenshots.

## Out of scope

- Vulnerabilities in upstream OpenWrt, ImmortalWrt, the Linux kernel, mt76,
  Python packages or GitHub infrastructure (report them upstream).
- Attacks requiring physical access to the sensing host or router beyond the
  documented firmware installation flow.
- Medical, safety-critical or law-enforcement use of the sensing output.
