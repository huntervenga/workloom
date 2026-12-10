import { continuationSubtasksResponseSchema, continueTaskInputSchema, continueTaskResponseSchema, type ContinuationSubtasks, type ContinueTaskInput } from '@workloom/contracts';
import { apiGet, prepareMutation } from '../../lib/api';
import { workspacePath } from '../workspace/queries';

export function continueTaskRequest(workspaceId: string, taskId: string, input: ContinueTaskInput) {
  return prepareMutation({ method: 'POST', path: `${workspacePath(workspaceId)}/tasks/${encodeURIComponent(taskId)}/continue`, input, inputSchema: continueTaskInputSchema, responseSchema: continueTaskResponseSchema });
}

export async function fetchContinuationSubtasks(workspaceId: string, taskId: string, signal?: AbortSignal): Promise<ContinuationSubtasks> {
  return (await apiGet(`${workspacePath(workspaceId)}/tasks/${encodeURIComponent(taskId)}/continue/subtasks`, continuationSubtasksResponseSchema, signal)).data;
}
