import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AppError } from '../../platform/common/app-errors';
import { Snapshot } from './compliance-validation';
import { CATALOG } from './calendar-catalog';
import { applicability, dates, delta, milestone, official, Rule, schedule } from './calendar-engine';
import { CLOSED, initial, Task } from './calendar-task';

export function applicableTask(task: Task, company: Snapshot) {
  if (!official(company) || !task.rule.verified || applicability(task.rule, company) !== 'APPLICABLE') return false;
  if (task.rule.cycle === 'EXPIRY') return task.period === company.profile[task.rule.condition];
  if (task.rule.cycle === 'ONCE') {
    const registered = company.profile.registered_on;
    return registered >= task.rule.effective && (!task.rule.expires || registered <= task.rule.expires);
  }
  if (task.rule.cycle === 'EVENT' || task.rule.cycle === 'REQUEST') return task.period >= company.profile.registered_on;
  return true;
}

export function reconcile(task: Task, company: Snapshot): Task {
  if (task.rule.cycle !== 'ONCE' || CLOSED.includes(task.state) || !applicableTask(task, company)) return task;
  const due = dates(company.profile.registered_on, task.rule);
  if (task.dates.original === due.original) return task;
  return {
    ...task, dates: due, profile: company.version, revision: task.revision + 1,
    state: task.state === 'NEW' ? 'NEW' : 'VERIFY', reviewer: '',
    note: 'Ngày đăng ký đã thay đổi. Kiểm tra lại hạn và hồ sơ trước khi tiếp tục.',
  };
}

export function activeMilestone(task: Task, today: string, rules: Rule[]) {
  if (CLOSED.includes(task.state)) return undefined;
  const current = rules.find((r) => r.code === task.rule.code);
  return milestone(delta(task.dates.internal, today), current?.reminders ?? task.rule.reminders);
}

@Injectable()
export class CalendarRepository {
  async lock(context: TransactionContext) {
    await context.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', ['compliance.calendar']);
  }

  async rules(context: TransactionContext) {
    const result = await context.query<{ definition: Rule }>(
      'SELECT DISTINCT ON (code) definition FROM app.compliance_rules ORDER BY code, version DESC');
    return CATALOG.map((rule) => {
      const saved = result.rows.find((r) => r.definition.code === rule.code)?.definition;
      if (!saved) return rule;
      return { ...rule, reminders: saved.reminders, lead: saved.lead, assignee: saved.assignee, version: saved.version };
    });
  }

  async configure(context: TransactionContext, rule: Rule, actor: string) {
    const result = await context.query(
      `INSERT INTO app.compliance_rules (code, version, definition, changed_by)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [rule.code, rule.version, rule, actor]);
    if (!result.rowCount) throw new AppError('VERSION_CONFLICT');
  }

  async tasks(context: TransactionContext) {
    const result = await context.query<{ snapshot: Task }>(
      'SELECT DISTINCT ON (task_key) snapshot FROM app.compliance_tasks ORDER BY task_key, revision DESC');
    return result.rows.map((r) => r.snapshot);
  }

  async history(context: TransactionContext, keys: string[]) {
    const result = await context.query<{ key: string; state: string; at: string; actor: string | null; note: string }>(
      `SELECT task_key AS key, snapshot->>'state' AS state, snapshot->>'note' AS note, changed_by AS actor,
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
       FROM app.compliance_tasks WHERE task_key = ANY($1::text[]) ORDER BY revision DESC`, [keys]);
    return result.rows;
  }

  async append(context: TransactionContext, task: Task, actor: string | null) {
    const result = await context.query(
      `INSERT INTO app.compliance_tasks (task_key, revision, profile_version, snapshot, changed_by)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [task.key, task.revision, task.profile, task, actor]);
    if (!result.rowCount) throw new AppError('VERSION_CONFLICT');
  }

  async refresh(context: TransactionContext, company: Snapshot, today: string) {
    if (!official(company)) return;
    const rules = await this.rules(context);
    const tasks: Task[] = [];
    const existing = await this.tasks(context);
    const known = new Set(existing.map((task) => task.key));
    for (const previous of existing) {
      if (!applicableTask(previous, company)) continue;
      const task = reconcile(previous, company);
      if (task !== previous) await this.append(context, task, null);
      tasks.push(task);
    }
    const year = Number(today.slice(0, 4));
    for (const rule of rules) {
      if (!rule.verified || applicability(rule, company) !== 'APPLICABLE') continue;
      const years = rule.cycle === 'ONCE' ? [Number(company.profile.registered_on.slice(0, 4))]
        : rule.cycle === 'EXPIRY' ? [Number(company.profile[rule.condition].slice(0, 4))] : [year, year + 1];
      for (const y of years) {
        for (const row of schedule(rule, company, y)) {
          const task = initial(rule, row.period, row.anchor, company.version);
          if (!known.has(task.key)) {
            known.add(task.key);
            await this.append(context, task, null);
            tasks.push(task);
          }
        }
      }
    }
    await this.notify(context, tasks, rules, today);
  }

  async notify(context: TransactionContext, tasks: Task[], rules: Rule[], today: string) {
    for (const task of tasks) {
      const stage = activeMilestone(task, today, rules);
      if (stage === undefined) continue;
      await context.query(
        `INSERT INTO app.compliance_reminders (task_key, revision, deadline, milestone)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [task.key, task.revision, task.dates.internal, stage]);
    }
  }

  async alerts(context: TransactionContext, actor: string, tasks: Task[], rules: Rule[], today: string) {
    const rows = await context.query<{ key: string; milestone: number; deadline: string }>(
      `SELECT m.task_key AS key, m.milestone, to_char(m.deadline, 'YYYY-MM-DD') AS deadline
       FROM app.compliance_reminders m WHERE m.task_key = ANY($2::text[]) AND NOT EXISTS
       (SELECT 1 FROM app.compliance_receipts r WHERE r.actor_id = $1 AND r.task_key = m.task_key
         AND r.deadline = m.deadline AND r.milestone = m.milestone) ORDER BY m.deadline`,
      [actor, tasks.map((t) => t.key)]);
    return rows.rows.filter((row) => tasks.some((task) => task.key === row.key && task.dates.internal === row.deadline &&
      activeMilestone(task, today, rules) === row.milestone));
  }

  async acknowledge(context: TransactionContext, actor: string, task: Task, stage: number) {
    const result = await context.query(
      `INSERT INTO app.compliance_receipts (actor_id, task_key, deadline, milestone)
       SELECT $1, task_key, deadline, milestone FROM app.compliance_reminders
       WHERE task_key = $2 AND deadline = $3 AND milestone = $4 ON CONFLICT DO NOTHING`,
      [actor, task.key, task.dates.internal, stage]);
    if (!result.rowCount) throw new AppError('VERSION_CONFLICT');
  }
}
