import { describe, expect, it } from 'vitest';
import { POWERFUL_MAX_MS } from '../domain/capabilities';
import { DEFAULT_SETTINGS, applyCommand } from '../domain/clim';
import type { ClimCommand, ClimSettings } from '../domain/types';
import {
  DAIKIN_PROFILE,
  adoptChanges,
  changesFor,
  expectedReading,
  firstSettings,
  targetOf,
  wantedFan,
  widenProfile,
  type DaikinReading,
  type DaikinUnit,
} from './daikin';

const NOW = 1_000_000;

const READING: DaikinReading = {
  power: true,
  mode: 'heat',
  temp: 21,
  fan: 'auto',
  vaneV: null,
  vaneH: null,
  roomTemp: 19,
  outdoorTemp: 6,
};

const run = (settings: ClimSettings, ...commands: ClimCommand[]): ClimSettings =>
  commands.reduce((next, command) => applyCommand(next, command, NOW), settings);

const heating = run(
  DEFAULT_SETTINGS,
  { type: 'power', on: true },
  { type: 'mode', mode: 'heat' },
  { type: 'setpoint', value: 21 },
);

const VERTICAL_ONLY = { ...DAIKIN_PROFILE, airflow: { ...DAIKIN_PROFILE.airflow, swingH: false } };

describe('ce que l’appli demande à la Daikin', () => {
  it('reprend marche, mode, consigne, ventilation et volets', () => {
    const settings = run(heating, { type: 'fan', fan: 2 }, { type: 'vanes', v: 'swing', h: 3 });
    expect(targetOf(settings, NOW, DAIKIN_PROFILE)).toEqual({
      power: true,
      mode: 'heat',
      temp: 21,
      fan: 2,
      vaneV: 'swing',
      vaneH: 3,
    });
    expect(targetOf(run(settings, { type: 'mode', mode: 'fan' }), NOW, DAIKIN_PROFILE).temp).toBeNull();
  });

  it('reproduit Powerful avec la consigne limite de l’unité et la ventilation la plus forte', () => {
    const powerful = run(heating, { type: 'powerful', on: true });
    expect(targetOf(powerful, NOW, DAIKIN_PROFILE)).toMatchObject({ temp: 30, fan: 5 });
    const cooling = run(heating, { type: 'mode', mode: 'cool' }, { type: 'powerful', on: true });
    expect(targetOf(cooling, NOW, DAIKIN_PROFILE)).toMatchObject({ temp: 18, fan: 5 });
    expect(targetOf(powerful, NOW, { ...DAIKIN_PROFILE, fanSpeeds: 0 }).fan).toBe('auto');
    expect(targetOf(powerful, NOW + POWERFUL_MAX_MS + 1, DAIKIN_PROFILE)).toMatchObject({ temp: 21, fan: 'auto' });
  });

  it('applique Econo Cool en restant dans la plage de l’unité', () => {
    const econo = run(heating, { type: 'setpoint', value: 11 }, { type: 'econoCool', on: true });
    expect(targetOf(econo, NOW, DAIKIN_PROFILE)).toMatchObject({ temp: 10, fan: 'quiet' });
  });

  it('ramène la ventilation à ce que l’unité propose', () => {
    const base = targetOf(heating, NOW, DAIKIN_PROFILE);
    expect(wantedFan({ ...base, fan: 4 }, { ...DAIKIN_PROFILE, fanSpeeds: 3 })).toBe(3);
    expect(wantedFan({ ...base, fan: 'quiet' }, { ...DAIKIN_PROFILE, quiet: false })).toBe('auto');
    expect(wantedFan({ ...base, fan: 2 }, { ...DAIKIN_PROFILE, fanSpeeds: 0 })).toBeNull();
    expect(wantedFan({ ...base, mode: 'dry', fan: 2 }, DAIKIN_PROFILE)).toBeNull();
  });
});

describe('écarts entre l’appli et l’unité', () => {
  it('ne trouve rien à envoyer quand l’unité est déjà au bon réglage', () => {
    const target = targetOf(heating, NOW, DAIKIN_PROFILE);
    expect(changesFor(READING, target, DAIKIN_PROFILE)).toEqual([]);
    expect(changesFor({ ...READING, temp: 21.5 }, { ...target, temp: 22 }, DAIKIN_PROFILE)).toEqual([]);
  });

  it('liste les réglages qui changent', () => {
    const target = targetOf(
      run(heating, { type: 'setpoint', value: 23 }, { type: 'vanes', v: 'swing' }),
      NOW,
      DAIKIN_PROFILE,
    );
    expect(changesFor(READING, target, DAIKIN_PROFILE)).toEqual(['temp', 'vaneV']);
    const off = targetOf(run(heating, { type: 'power', on: false }), NOW, DAIKIN_PROFILE);
    expect(changesFor(READING, off, DAIKIN_PROFILE)).toEqual(['power']);
  });

  it('prévoit le nouvel état après un changement de mode', () => {
    const target = targetOf(run(heating, { type: 'mode', mode: 'dry' }), NOW, DAIKIN_PROFILE);
    expect(expectedReading(READING, target, DAIKIN_PROFILE)).toMatchObject({ mode: 'dry', temp: null, fan: null });
    expect(changesFor(READING, target, DAIKIN_PROFILE)).toEqual(['mode', 'temp', 'fan']);
  });

  it('ignore un axe que l’unité ne propose pas', () => {
    const target = targetOf(run(heating, { type: 'vanes', h: 'swing' }), NOW, VERTICAL_ONLY);
    expect(changesFor(READING, target, VERTICAL_ONLY)).toEqual([]);
    expect(changesFor({ ...READING, vaneH: 'swing' }, target, VERTICAL_ONLY)).toEqual([]);
  });
});

describe('réglages faits à la télécommande', () => {
  it('reprend tout au premier contact, avec les consignes mémorisées par l’unité', () => {
    const unit: DaikinUnit = {
      reading: { ...READING, vaneV: 'swing' },
      setpoints: { heat: 21, cool: 25, auto: 23.5 },
      operating: true,
    };
    const powerful = run(DEFAULT_SETTINGS, { type: 'power', on: true }, { type: 'powerful', on: true });
    const settings = firstSettings(powerful, unit, NOW);
    expect(settings).toMatchObject({ power: true, mode: 'heat', fan: 'auto', vaneV: 'swing', powerfulUntil: null });
    expect(settings.setpoints).toEqual({ heat: 21, cool: 25, auto: 24 });
  });

  it('adopte seulement ce qui a changé depuis le dernier relevé', () => {
    const settings = run(heating, { type: 'econoCool', on: true });
    expect(adoptChanges(settings, READING, READING, NOW)).toBe(settings);
    const warmer = adoptChanges(settings, READING, { ...READING, temp: 23 }, NOW);
    expect(warmer).toMatchObject({ econoCool: false });
    expect(warmer.setpoints.heat).toBe(23);
    expect(adoptChanges(settings, READING, { ...READING, power: false }, NOW)).toMatchObject({
      power: false,
      econoCool: true,
    });
  });

  it('suit l’oscillation et retombe sur la dernière position quand elle s’arrête', () => {
    const swinging = adoptChanges(heating, READING, { ...READING, vaneV: 'swing', vaneH: 'swing' }, NOW);
    expect(swinging).toMatchObject({ vaneV: 'swing', vaneH: 'swing' });
    const stopped = adoptChanges(swinging, { ...READING, vaneV: 'swing', vaneH: 'swing' }, READING, NOW);
    expect(stopped).toMatchObject({ vaneV: swinging.lastRow, vaneH: swinging.lastCol });
  });

  it('change de mode sans écraser la consigne des autres modes', () => {
    const cooling = adoptChanges(heating, READING, { ...READING, mode: 'cool', temp: 26 }, NOW);
    expect(cooling).toMatchObject({ mode: 'cool' });
    expect(cooling.setpoints).toMatchObject({ cool: 26, heat: 21 });
    expect(adoptChanges(heating, READING, { ...READING, mode: null }, NOW).mode).toBe('heat');
  });

  it('élargit le profil avec ce que l’unité révèle au fil des relevés', () => {
    const dry = {
      ...DAIKIN_PROFILE,
      fanSpeeds: 0,
      quiet: false,
      airflow: { ...DAIKIN_PROFILE.airflow, swingH: false },
    };
    const cool = { ...DAIKIN_PROFILE, airflow: { ...DAIKIN_PROFILE.airflow, swingV: false } };
    expect(widenProfile(dry, cool)).toMatchObject({
      fanSpeeds: 5,
      quiet: true,
      airflow: { swingV: true, swingH: true },
    });
  });
});
