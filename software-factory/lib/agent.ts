import { WorkflowAgent } from '@ai-sdk/workflow'
import { getStepMetadata } from 'workflow'
import { factoryModel } from './gateway'
import { getFortressModelConfig, requireSafePayload, type FortressTier } from './fortress-core'
import { observe } from './observe'

// Workflow serializes this reference and builds the model inside the model
// step. The wrapper and its observer never cross a durable step boundary.
async function workflowModel() {
  'use step'
  const { stepId, stepStartedAt } = getStepMetadata()
  return factoryModel(getFortressModelConfig('standard'), observe('workflow-agent', stepId, stepStartedAt))
}

async function cyberAuditorModel() {
  'use step'
  const { stepId, stepStartedAt } = getStepMetadata()
  return factoryModel(getFortressModelConfig('cyber-auditor'), observe('workflow-agent', stepId, stepStartedAt))
}

export async function runAgent(instructions: string, prompt: string, tier: FortressTier = 'standard') {
  requireSafePayload({ instructions, prompt })
  const config = getFortressModelConfig(tier)
  const agent = new WorkflowAgent({
    model: config.tier === 'cyber-auditor' ? cyberAuditorModel : workflowModel,
    instructions, telemetry: config.telemetry, maxRetries: 2, maxOutputTokens: config.maxOutputTokens,
  })
  const result = await agent.generate({ prompt })
  const text = result.steps.at(-1)?.text ?? ''
  requireSafePayload(text)
  return text
}
