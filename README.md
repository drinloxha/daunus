## daunus
Powering Your Edge with Cutting-Edge Framework.


# example: 

use_cases/helthz/index.ts
```typescript
import { struct } from 'daunus';

const healthz = struct({ success: true });

export default healthz.noParams();
```

## SMTP Test Tool for Vercel

Ky repo tani ka nje mjet te thjeshte SMTP testues qe mund ta deploy ne Vercel:

- UI: `public/smtp-test.html`
- API serverless: `api/smtp-test.js`

### Deploy ne Vercel (hap pas hapi)

#### Opsioni A: Vercel Dashboard (ma e lehta)

1. Shtyje kodin ne GitHub/GitLab/Bitbucket.
2. Ne Vercel kliko **Add New Project** dhe lidhe repository.
3. Vercel e detekton automatikisht projektin (nuk ke nevoje per build custom per kete tool).
4. Kliko **Deploy**.
5. Pas deploy-it hape njeren prej ketyre URL-ve:
   - `https://<your-domain>/smtp-test`
   - `https://<your-domain>/smtp-test.html`

#### Opsioni B: Vercel CLI

```bash
npm i -g vercel
vercel login
vercel
vercel --prod
```

Pastaj hape:
- `https://<your-domain>/smtp-test`

### Rruget qe ke gati

- UI: `/smtp-test` (rewrite ne `public/smtp-test.html`)
- API: `POST /api/smtp-test`

### API request body (`POST /api/smtp-test`)

```json
{
  "host": "smtp.example.com",
  "username": "user@example.com",
  "password": "secret",
  "testEmail": "receiver@example.com",
  "forcedPort": 587
}
```

### E rendesishme per Vercel

Ne disa plane/rajone, lidhjet direkte SMTP ne portet 25/465/587 mund te bllokohen. Nese ndodh kjo, perdor nje provider me HTTP API (p.sh. Resend, SendGrid API, Mailgun API) per dhenie email-i ne prodhim.


### Troubleshooting (Vercel Build)

Nese shfaqet gabimi:
`Error: Function Runtimes must have a valid version, for example now-php@1.0.0` 

- Per kete repo, mbaje `vercel.json` pa `functions.runtime` (dhe pa `functions` fare nese s'ke nevoje), sepse route-i `api/smtp-test.js` funksionon automatikisht si Node Serverless Function.
- Nese Build Logs tregojne `Cloning ... (Branch: main, Commit: ...)`, atehere po deploy-on `main`. Duhet me merge/rebase ndryshimet e branch-it tend ne `main` ose me nderru Production Branch te projektit ne branch-in e sakte.
