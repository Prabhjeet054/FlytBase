import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DroneSimulatorService } from '../csiClient.js';
import { DRONE_PROFILES } from '../profiles.js';
import { botAckDelayMs, botHeartbeats, botPosition, botWillAck, parseInviteUrl } from './bots.js';
import { parseSimArgs } from './cli.js';
import { formatScenarioTime } from './format.js';
import { createLiveHost, createRecordingHost } from './host.js';
import { runScenario } from './runner.js';
import { chemicalFire } from './scenarios/chemical-fire.js';
import { dataCentreBreakin } from './scenarios/data-centre-breakin.js';
import { floodEstate } from './scenarios/flood-estate.js';
import { parkSearch } from './scenarios/park-search.js';

describe('scenario runner', () => {
  it('records chemical-fire outcomes, including the roof person at T+6:00', async () => {
    const host = createRecordingHost();
    const dir = mkdtempSync(join(tmpdir(), 'lir-scenario-'));
    const outcomesPath = join(dir, 'chemical-fire-expected.json');
    const timers: Array<{ at: number; ran: boolean; fn: () => void }> = [];
    let now = 0;
    function drain() {
      let next = timers
        .filter((timer) => !timer.ran && timer.at <= now)
        .sort((a, b) => a.at - b.at)[0];
      while (next) {
        next.ran = true;
        next.fn();
        next = timers
          .filter((timer) => !timer.ran && timer.at <= now)
          .sort((a, b) => a.at - b.at)[0];
      }
    }
    const pending = runScenario({
      scenario: chemicalFire,
      speed: 4,
      host,
      outcomesPath,
      schedule(fn, wallMs) {
        timers.push({ at: now + wallMs, ran: false, fn });
        drain();
      },
    });
    expect(host.lines.some((line) => line.includes('person_on_roof detected at T+6:00'))).toBe(
      false,
    );
    now = (6 * 60_000) / 4;
    drain();
    expect(host.lines.some((line) => line.includes('person_on_roof detected at T+6:00'))).toBe(
      true,
    );
    now = chemicalFire.durationMs / 4;
    drain();
    const file = await pending;
    expect(file.speed).toBe(4);
    const saved = JSON.parse(readFileSync(outcomesPath, 'utf8')) as {
      outcomes: Array<{ label: string }>;
    };
    expect(
      saved.outcomes.some((outcome) => outcome.label === 'person_on_roof detected at T+6:00'),
    ).toBe(true);
    expect(chemicalFire.durationMs).toBe(45 * 60_000);
    expect(formatScenarioTime(6 * 60_000)).toBe('T+6:00');
    const loss = chemicalFire.steps.find((step) => step.action.type === 'link_loss');
    const frozen = chemicalFire.steps.find((step) => step.action.type === 'freeze_stream');
    expect(loss?.action).toMatchObject({ durationMs: 20_000 });
    expect(frozen?.action).toMatchObject({ durationMs: 40_000, streamId: 'thermal' });
  });

  it('covers search, flood, and the short break-in', () => {
    expect(parkSearch.bots).toHaveLength(12);
    expect(parkSearch.bots.some((bot) => (bot.stopForMs ?? 0) >= 10 * 60_000)).toBe(true);
    expect(parkSearch.bots.some((bot) => bot.phoneDiesAtMs !== undefined)).toBe(true);
    expect(parkSearch.bots.some((bot) => bot.noGo !== undefined)).toBe(true);
    expect(parkSearch.bots.filter((bot) => bot.ack === 'never')).toHaveLength(1);
    expect(parkSearch.bots.filter((bot) => bot.ack === 'random').length).toBeGreaterThan(0);
    const stopped = parkSearch.bots.find((bot) => bot.stopForMs !== undefined)!;
    expect(botPosition(stopped, stopped.stopAtMs! + 60_000)).toEqual(
      botPosition(stopped, stopped.stopAtMs!),
    );
    const dead = parkSearch.bots.find((bot) => bot.phoneDiesAtMs !== undefined)!;
    expect(botHeartbeats(dead, dead.phoneDiesAtMs! - 1)).toBe(true);
    expect(botHeartbeats(dead, dead.phoneDiesAtMs!)).toBe(false);
    const intruder = parkSearch.bots.find((bot) => bot.noGo)!;
    expect(botPosition(intruder, intruder.enterNoGoAtMs!)).toEqual(intruder.noGo);
    const quiet = parkSearch.bots.find((bot) => bot.ack === 'never')!;
    expect(botWillAck(quiet)).toBe(false);
    const talker = parkSearch.bots.find((bot) => bot.ack === 'random')!;
    expect(botAckDelayMs(talker, 0)).toBe(talker.ackDelayMs!.min);
    expect(botAckDelayMs(talker, 1)).toBe(talker.ackDelayMs!.max);
    expect(floodEstate.steps.some((step) => step.action.type === 'water_level')).toBe(true);
    expect(floodEstate.steps.some((step) => step.outcome?.includes('water_level_cm'))).toBe(true);
    expect(dataCentreBreakin.durationMs).toBeLessThan(10 * 60_000);
    expect(
      parseInviteUrl('http://localhost:5173/j/abcdefghijklmnopqrstuvwxyz0123456789ABC').token,
    ).toBe('abcdefghijklmnopqrstuvwxyz0123456789ABC');
  });

  it('drives drones, sensor water, link loss, and a frozen stream', () => {
    const service = new DroneSimulatorService({
      csiUrl: 'ws://127.0.0.1:9/csi',
      simApiKey: 'scenario',
      videoHz: 0,
      autoConnect: false,
      autoStartTimers: false,
    });
    const host = createLiveHost(service, '', 4);
    const m30t = DRONE_PROFILES[0]!.droneId;
    host.apply({ type: 'takeoff', drone: 'm30t', altM: 40 }, 4, () => undefined);
    expect(service.getDrone(m30t)?.getSnapshot().flightMode).toBe('taking_off');
    host.apply({ type: 'water_level', cm: 42 }, 4, () => undefined);
    const sensor = service.getDrone('d0000004-0000-4000-8000-000000000004');
    expect(sensor?.buildTelemetryMessage(Date.now())?.fields.water_level_cm?.value).toBe(42);
    const started = Date.now();
    host.apply({ type: 'link_loss', drone: 'm30t', durationMs: 20_000 }, 4, () => undefined);
    expect(service.getDrone(m30t)?.isLinkLost(started + 1_000)).toBe(true);
    expect(service.getDrone(m30t)?.isLinkLost(started + 6_000)).toBe(false);
    const resumes: number[] = [];
    host.apply(
      { type: 'freeze_stream', drone: 'm30t', streamId: 'thermal', durationMs: 40_000 },
      4,
      (_fn, wallMs) => resumes.push(wallMs),
    );
    expect(resumes).toEqual([10_000]);
    host.close();
  });

  it('parses the sim CLI', () => {
    const args = parseSimArgs([
      'run',
      'chemical-fire',
      '--incident',
      '11111111-1111-4111-8111-111111111111',
      '--invite',
      'http://localhost:5173/j/abcdefghijklmnopqrstuvwxyz0123456789ABC',
      '--speed',
      '4',
    ]);
    expect(args.scenario).toBe('chemical-fire');
    expect(args.speed).toBe(4);
    expect(args.incidentId).toBe('11111111-1111-4111-8111-111111111111');
    expect(args.outcomesPath.endsWith('chemical-fire-expected.json')).toBe(true);
  });
});
