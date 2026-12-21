import { WorkflowAgent } from '@ai-sdk/workflow'
import { getStepMetadata } from 'workflow'
import { factoryModel, telemetry } from './gateway'
import { observe } from './observe'

// Workflow serializes this reference and builds the model inside the model
// step. The wrapper and its observer never cross a durable step boundary.
async function workflowModel() {
  'use step'
  const { stepId, stepStartedAt } = getStepMetadata()
  return factoryModel(observe('workflow-agent', stepId, stepStartedAt))
}

export async function runAgent(instructions: string, prompt: string) {
  const agent = new WorkflowAgent({
    model: workflowModel, instructions, telemetry, maxRetries: 2, maxOutputTokens: 512,
  })
  const result = await agent.generate({ prompt })
  return result.steps.at(-1)?.text ?? ''
}
