# Software Factory staging package

The public MyAmerica repository contains a static website. This package is an isolated Next.js Workflow runtime. Its Vercel root directory is `software-factory/`. Use a separate private staging project and a private mirror of this repository for the nightly worker. The public website is not an acceptable nightly publishing target.

## Local verification

From this directory, use Node 24 or later.

```sh
npm ci
npm run typecheck
npm run test:integration
npm run build
```

From the repository root after `npm ci --prefix software-factory`, `pnpm test` runs the static Fortress rules and all CANARY-01 and integration tests. The GitHub Actions Fortress gates workflow runs these checks for pull requests. Package installation remains locked by `software-factory/package-lock.json`.

The application uses the AI Gateway OIDC credential from the Vercel runtime. Sandbox creation passes only the managed AI Gateway credential. The model middleware enforces ZDR, no prompt training, US inference, and Anthropic/Bedrock routing. The current selected model is Claude Sonnet 4.6, which offers both providers in the US with ZDR and no training.

Fortress v3.0 adds the nightly defensive review of server routes, locked dependencies, current npm registry advisories and rejected trace entries. The build generates a route and package inventory without copying source text. The nightly registry check sends only validated names and pinned versions from the public npm registry. The cyber-auditor tier uses the existing secure model and sees counts only, with deterministic findings preserved even if the model fails. The same job proposes one verified retry or recovery lesson and a regression test as a private staging draft. Trace and workflow retention controls are unchanged.

Only fixed public documentation topics can leave the external lookup boundary. The four-field trace drain removes arbitrary values and uses opaque task identifiers. OTel exports metadata only. The nightly route reads the previous UTC day, admits one worker at a time, and is disabled unless the owner explicitly enables `FACTORY_REFLECTION_ENABLED`. It also requires `CRON_SECRET`.

Live staging verification created and stopped a Sandbox with a managed Gateway credential and wrote and read a four-field synthetic Drive record. The Workflow runtime started successfully, but the selected model rejected the free-tier account. Gateway errors are reduced to a safe status and retry classification before crossing the workflow boundary. Keep the nightly worker disabled until paid AI Gateway eligibility and a successful ZDR inference run have been verified.

## Owner handoff

1. Keep the public MyAmerica deployment separate. Provision a private staging project and mirror with a `staging` branch, the same directory layout, and the portable skill under `skills/grokbot/trace-harvester/SKILL.md`.
2. Bind the Vercel Drive to that staging project. The production resource name is `prod-agent-traces`. CLI syntax verified with `vercel drives get-or-create --help` is `vercel drives get-or-create prod-agent-traces --project <approved-project> --region iad1 --scope zay-blip`. Run only after the owner approves the project and resource.
3. Configure the placeholder names in `.env.example` on the trusted server. The reflection publisher requires a private repository and a scoped GitHub credential for contents and draft PRs. Verify the Board team, private channel, Dot profile, and Grokbot profile before enabling delegation.
4. In Vercel AI Gateway Settings, Restrictions, enable Zero Data Retention and Disallow Prompt Training. Confirm team plan eligibility and the selected US model endpoint. In Cursor Team Settings, enforce Privacy Mode. Verify the saved policy before a production run.
5. Test the real gateway, Drive, Board and scheduler with synthetic inputs in staging. Only after the owner approves can the nightly worker be enabled or production settings changed.

References: [AI Gateway controls](https://vercel.com/docs/ai-gateway/security-and-compliance), [ZDR](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr), [Cursor Security](https://cursor.com/security#privacy-mode).
