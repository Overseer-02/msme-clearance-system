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

### Initial System Setup (Real Inputs)
- **Barangay Admin (Initial Account):** `admin@cabuyao.local` / `Admin123!` (configurable via `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables).
- **Compliance Staff Accounts:** Created by the Barangay Admin inside **Manage Categories & Penalty Rules -> Create Compliance Staff / Admin Account**.
- **MSME Applicants:** Self-register directly via the **MSME Register** tab, register their business profile, attach requirement documents, and submit for pre-screening.
- **Public Verification:** Anyone/inspectors can verify issued Reference Codes or QR Verification Tokens at `/verify` without logging in.

## Deploy Publicly on Render.com
1. Push your repository to GitHub (`git push`).
2. Go to [render.com](https://render.com) -> **New + -> Blueprint** -> select this repo -> **Apply**.
3. Wait ~2 minutes for Render to deploy with Node 24 (`render.yaml`).
