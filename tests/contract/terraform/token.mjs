// Prints an admin API token for the Terraform run.
import { api } from '../lib.mjs';
const t = await api('/tokens', { name: `terraform ${Date.now()}`, role: 'admin' });
process.stdout.write(t.token);
