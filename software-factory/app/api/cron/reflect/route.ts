import { timingSafeEqual } from 'node:crypto'
import { fortressNightly } from '../../../../workflows/fortress-nightly'
import { startWorker } from '../../../../lib/start'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || process.env.FACTORY_REFLECTION_ENABLED !== 'true') {
    return new Response(null, { status: 404 })
  }
  const expected = Buffer.from('Bearer ' + secret)
  const supplied = Buffer.from(request.headers.get('authorization') ?? '')
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return new Response(null, { status: 401 })
  }
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  const result = await startWorker(fortressNightly, day)
  return Response.json({ duplicate: result.duplicate }, { status: result.duplicate ? 200 : 202 })
}
