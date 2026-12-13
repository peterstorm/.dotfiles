// A task is valid when its check discriminates: the untouched fixture fails it and the
// fixture with the reference solution laid over it passes. Run before trusting a task.
import type { Task } from '../domain/model.ts';
import type { DisposableWorkspace } from './run-arm.ts';
import type { Result } from '../../../shared/result.ts';

export type TaskVerdict = Readonly<{
  task: Task['id'];
  fixtureFails: boolean;
  solutionPasses: boolean;
  // The check's output tail of whichever side was wrong, for diagnosis.
  detail: string;
}>;

export type ValidatePorts = Readonly<{
  openSandbox: (task: Task, withSolution: boolean) => Promise<Result<DisposableWorkspace, { message: string }>>;
}>;

const checkOutcome = async (ports: ValidatePorts, task: Task, withSolution: boolean): Promise<{ passed: boolean; output: string }> => {
  const opened = await ports.openSandbox(task, withSolution);
  if (!opened.ok) return { passed: false, output: `sandbox failed: ${opened.error.message}` };
  try {
    const result = await opened.value.check();
    return { passed: result.exitCode === 0 && !result.timedOut, output: result.output };
  } finally {
    await opened.value.dispose();
  }
};

export const validateTask = async (task: Task, ports: ValidatePorts): Promise<TaskVerdict> => {
  const fixture = await checkOutcome(ports, task, false);
  const solution = await checkOutcome(ports, task, true);
  const detail = [fixture.passed ? fixture.output.slice(-1500) : '', solution.passed ? '' : solution.output.slice(-1500)]
    .filter((s) => s !== '')
    .join('\n---\n');
  return { task: task.id, fixtureFails: !fixture.passed, solutionPasses: solution.passed, detail };
};
