import { withWorkflow } from 'workflow/next'
import type { NextConfig } from 'next'

const config: NextConfig = {
  serverExternalPackages: ['@vercel/drives', '@vercel/sandbox'],
}
export default withWorkflow(config)
