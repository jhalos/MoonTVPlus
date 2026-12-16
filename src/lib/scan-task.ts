/* eslint-disable @typescript-eslint/no-explicit-any, no-console */

/**
 * 后台扫描任务管理
 * 任务状态同时持久化到数据库：Cloudflare Workers 的 isolate 不共享内存，
 * 进度查询可能落在另一个 isolate，只靠内存 Map 会查不到任务。
 */

import { db } from '@/lib/db';

export interface ScanTask {
  id: string;
  status: 'running' | 'completed' | 'failed';
  progress: {
    current: number;
    total: number;
    currentFolder?: string;
  };
  result?: {
    total: number;
    new: number;
    existing: number;
    errors: number;
  };
  error?: string;
  startTime: number;
  endTime?: number;
}

const tasks = new Map<string, ScanTask>();

const SCAN_TASK_KEY = 'video.scan-task';

async function persistScanTask(task: ScanTask): Promise<void> {
  try {
    await db.setGlobalValue(SCAN_TASK_KEY, JSON.stringify(task));
  } catch (error) {
    console.warn('[ScanTask] 持久化任务状态失败:', error);
  }
}

export async function createScanTask(): Promise<string> {
  const id = `scan_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  const task: ScanTask = {
    id,
    status: 'running',
    progress: {
      current: 0,
      total: 0,
    },
    startTime: Date.now(),
  };
  tasks.set(id, task);
  await persistScanTask(task);
  return id;
}

export async function getScanTask(id: string): Promise<ScanTask | null> {
  const cached = tasks.get(id);
  if (cached) return cached;
  try {
    const raw = await db.getGlobalValue(SCAN_TASK_KEY);
    if (raw) {
      const task = JSON.parse(raw) as ScanTask;
      if (task.id === id) {
        tasks.set(id, task);
        return task;
      }
    }
  } catch (error) {
    console.warn('[ScanTask] 读取持久化任务状态失败:', error);
  }
  return null;
}

export function updateScanTaskProgress(
  id: string,
  current: number,
  total: number,
  currentFolder?: string
): void {
  let task = tasks.get(id);
  if (!task) {
    // 如果任务不存在（可能因为模块重新加载），重新创建任务
    console.warn(`[ScanTask] 任务 ${id} 不存在，重新创建`);
    task = {
      id,
      status: 'running',
      progress: {
        current: 0,
        total: 0,
      },
      startTime: Date.now(),
    };
    tasks.set(id, task);
  }
  task.progress = { current, total, currentFolder };
  void persistScanTask(task);
}

export async function completeScanTask(
  id: string,
  result: ScanTask['result']
): Promise<void> {
  let task = tasks.get(id);
  if (!task) {
    // 如果任务不存在（可能因为模块重新加载），重新创建任务
    console.warn(`[ScanTask] 任务 ${id} 不存在，重新创建并标记为完成`);
    task = {
      id,
      status: 'completed',
      progress: {
        current: result?.total || 0,
        total: result?.total || 0,
      },
      startTime: Date.now() - 60000, // 假设任务运行了1分钟
      endTime: Date.now(),
      result,
    };
    tasks.set(id, task);
    await persistScanTask(task);
    return;
  }
  task.status = 'completed';
  task.result = result;
  task.endTime = Date.now();
  await persistScanTask(task);
}

export async function failScanTask(id: string, error: string): Promise<void> {
  let task = tasks.get(id);
  if (!task) {
    // 如果任务不存在（可能因为模块重新加载），重新创建任务
    console.warn(`[ScanTask] 任务 ${id} 不存在，重新创建并标记为失败`);
    task = {
      id,
      status: 'failed',
      progress: {
        current: 0,
        total: 0,
      },
      startTime: Date.now() - 60000, // 假设任务运行了1分钟
      endTime: Date.now(),
      error,
    };
    tasks.set(id, task);
    await persistScanTask(task);
    return;
  }
  task.status = 'failed';
  task.error = error;
  task.endTime = Date.now();
  await persistScanTask(task);
}

export function cleanupOldTasks(): void {
  const now = Date.now();
  const maxAge = 60 * 60 * 1000; // 1小时

  for (const [id, task] of Array.from(tasks.entries())) {
    if (task.endTime && now - task.endTime > maxAge) {
      tasks.delete(id);
    }
  }
}
