import type { ExpectedOutcome, ExpectedOutcomesFile, Scenario } from './types.js';

export function formatScenarioTime(atMs: number): string {
  const total = Math.max(0, Math.round(atMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `T+${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function minutes(value: number): number {
  return Math.round(value * 60_000);
}

export function expectedOutcomes(scenario: Scenario, speed = 1): ExpectedOutcomesFile {
  const outcomes: ExpectedOutcome[] = scenario.steps.flatMap((step, index) => {
    if (!step.outcome) return [];
    return [{ id: `${scenario.id}:${index}`, atMs: step.atMs, label: step.outcome }];
  });
  for (const bot of scenario.bots) {
    if (bot.stopForMs !== undefined && bot.stopForMs >= 10 * 60_000) {
      outcomes.push({
        id: `${bot.id}:stopped`,
        atMs: bot.stopAtMs ?? bot.joinAtMs,
        label: `${bot.id} stopped moving for ${Math.round(bot.stopForMs / 60_000)} min at ${formatScenarioTime(bot.stopAtMs ?? bot.joinAtMs)}`,
      });
    }
    if (bot.phoneDiesAtMs !== undefined) {
      outcomes.push({
        id: `${bot.id}:phone_died`,
        atMs: bot.phoneDiesAtMs,
        label: `${bot.id} phone died at ${formatScenarioTime(bot.phoneDiesAtMs)}`,
      });
    }
    if (bot.enterNoGoAtMs !== undefined) {
      outcomes.push({
        id: `${bot.id}:no_go`,
        atMs: bot.enterNoGoAtMs,
        label: `${bot.id} entered no-go zone at ${formatScenarioTime(bot.enterNoGoAtMs)}`,
      });
    }
    if (bot.ack === 'never') {
      outcomes.push({
        id: `${bot.id}:dead_spot`,
        atMs: bot.joinAtMs,
        label: `${bot.id} never acks urgent messages`,
      });
    }
  }
  return {
    scenario: scenario.id,
    title: scenario.title,
    durationMs: scenario.durationMs,
    speed,
    outcomes,
  };
}
