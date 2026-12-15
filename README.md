# QR-Verified MSME Business Permit Pre-Screening and Renewal Compliance Tracking Web System

**Group 12 — University of Cabuyao (CCS — CSP109/CSP113)**  
Group Leader: Lorena, John Brian  
Lead Programmer: Corminal, Cyron Vince Noah

## Run Locally
```bash
npm install
npm test
npm start
```
Open `http://localhost:3000`.

### Demo Accounts (Built into Seed Data)
- **MSME Applicant:** `msme@cabuyao.local` / `Msme123!`
- **Compliance Staff:** `staff@cabuyao.local` / `Staff123!`
- **Barangay Admin:** `admin@cabuyao.local` / `Admin123!`
- **Public Verification (No Login):** Visit `/verify/MSME-2026-DEMO01` or `/verify/MSME-2026-DEMO03`

## Make It Publicly Accessible (2 Free Options)

### Option A: Permanent Public URL (Render.com — Recommended for Defense)
1. Push this folder to a GitHub repository.
2. Go to [render.com](https://render.com), click **New + -> Web Service**, connect your repo (or use `render.yaml` via **New + -> Blueprint**).
3. Wait ~2 minutes for Render to build with Node 24. You get a permanent `https://...onrender.com` URL where QR codes automatically embed your public link!

### Option B: Instant Temporary Public Link from Your PC
While `npm start` is running on port `3000`, open a second terminal and run:
```bash
npx localtunnel --port 3000
```
*(Or use `cloudflared tunnel --url http://localhost:3000` if Cloudflare Tunnel is installed.)*
