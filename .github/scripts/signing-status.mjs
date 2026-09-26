import { appendFileSync } from 'node:fs';

// Values stay in the environment; log names only.
const requirements = JSON.parse(process.env.SIGNING_REQUIREMENTS);
for (const [platform, names] of Object.entries(requirements)) {
  const missing = names.filter((name) => !process.env[name]);
  appendFileSync(process.env.GITHUB_OUTPUT, `${platform}=${missing.length === 0}\n`);
  if (missing.length) {
    const message = `${platform} release blocked: configure ${missing.join(', ')}. No unsigned release will be published.`;
    console.log(`::warning::${message}`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${message}\n`);
  } else {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${platform}: signing credentials are configured; signatures still must verify.\n`);
  }
}
