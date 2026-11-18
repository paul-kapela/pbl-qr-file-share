Project for Project Based Learning English classes at Warsaw University of Technology

## QR Transfer – Milestone 0 (speed test)

Docs: `docs/requirements.md`, `docs/design.md`.

```sh
npm install
npm run dev      # HTTPS dev server, reachable from the LAN
npm test
```

1. Open the **Network** URL printed by `npm run dev` on both devices (accept the self-signed certificate warning).
2. Device A: **Send** → pick a profile and fps → **Start**.
3. Device B: **Receive** → point the camera at A's screen until the preview border turns green.
4. Wait ~30 s, then **Copy results**.
