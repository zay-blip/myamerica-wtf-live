import { Sandbox } from '@vercel/sandbox'

// The guest receives a platform-managed placeholder. No env forwarding,
// host mounts, repository clone, GitHub credential or persistent filesystem.
export function launchSandbox() {
  return Sandbox.create({
    credentials: { aiGateway: true },
    networkPolicy: { allow: ['ai-gateway.vercel.sh'] },
    region: 'iad1',
    persistent: false,
  })
}
