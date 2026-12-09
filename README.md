Project for Project Based Learning English classes at Warsaw University of Technology

## QR Transfer

Docs: `docs/requirements.md`, `docs/design.md`.

```sh
npm install
npm run dev      # HTTPS dev server, reachable from the LAN
npm test
```

1. Open the **Network** URL printed by `npm run dev` on both devices (accept the self-signed certificate warning).
2. Device A: **Send** → choose a file → **Show invitation**.
3. Device B: **Receive** → point the front camera at the invitation → **Accept**.
4. Keep both screens and cameras facing each other. Each DATA QR stays visible until the receiver's ACK QR is read.
5. After checksum verification, Device B can save the received file.

The development-only **Loopback** page runs the same M1 sender and receiver
sessions through in-memory QR rendering and the same ZXing decoder worker.
