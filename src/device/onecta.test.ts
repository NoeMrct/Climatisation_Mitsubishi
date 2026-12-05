import { describe, expect, it } from 'vitest';
import { POWERFUL_MAX_MS } from '../domain/capabilities';
import { DEFAULT_SETTINGS, applyCommand } from '../domain/clim';
import type { ClimCommand, ClimSettings } from '../domain/types';
import {
  FAN,
  HORIZONTAL,
  UNIT,
  VERTICAL,
  daikinDevice,
  devices,
  everyMode,
  heatPumpDevice,
  withMode,
  type UnitSpec,
} from '../test/onecta';
import {
  adoptChanges,
  applyPatch,
  findUnit,
  initialSettings,
  listUnits,
  patchesFor,
  profileOf,
  readUnit,
  targetOf,
  type JsonObject,
  type OnectaUnit,
} from './onecta';

const NOW = 1_000_000;
const HEATING = '/operationModes/heating';
const COOLING = '/operationModes/cooling';

function unitOf(overrides: Partial<UnitSpec> = {}): OnectaUnit {
  const unit = findUnit(devices(daikinDevice(overrides)));
  if (!unit) throw new Error('unité de test introuvable');
  return unit;
}

const pointOf = (overrides: Partial<UnitSpec> = {}): JsonObject => unitOf(overrides).point;

const settingsFrom = (point: JsonObject): ClimSettings =>
  adoptChanges(initialSettings(DEFAULT_SETTINGS, point), null, readUnit(point), NOW);

const run = (settings: ClimSettings, ...commands: ClimCommand[]): ClimSettings =>
  commands.reduce((next, command) => applyCommand(next, command, NOW), settings);

const patches = (point: JsonObject, settings: ClimSettings, speeds = 5) =>
  patchesFor(point, targetOf(settings, NOW, point, speeds));

const limitedModes = {
  cooling: {
    setpoint: { value: 21, min: 16, max: 32, step: 0.1 },
    fan: { values: ['auto', 'fixed'], value: 'auto', fixed: { value: 2, min: 1, max: 3 } },
  },
  fanOnly: { fan: { values: ['auto', 'fixed'], value: 'auto', fixed: { value: 2, min: 1, max: 3 } } },
  dry: { fan: { values: ['auto'], value: 'auto' } },
};
const limited: Partial<UnitSpec> = {
  model: null,
  operation: 'cooling',
  operations: ['fanOnly', 'cooling', 'dry'],
  modes: limitedModes,
};

const fixedVertical = { values: ['swing', 'fixed'], value: 'swing', fixed: { value: 1, min: 1, max: 5 } };

describe('lecture d’une clim Daikin par le cloud Onecta', () => {
  it('trouve l’unité de climatisation, même derrière une pompe à chaleur', () => {
    const unit = findUnit(devices(heatPumpDevice(), daikinDevice()));
    expect(unit).toMatchObject({
      gatewayId: 'gw-salon',
      pointId: 'climateControl',
      name: 'Salon',
      model: 'FTXM35R2V1B',
      online: true,
    });
    expect(Object.keys(unit?.point ?? {})).not.toContain('schedule');
  });

  it('choisit l’unité demandée par son nom ou son identifiant', () => {
    const list = devices(daikinDevice(), daikinDevice({ id: 'gw-chambre', name: 'Chambre' }));
    expect(findUnit(list, 'Chambre')?.gatewayId).toBe('gw-chambre');
    expect(findUnit(list, 'gw-salon')?.name).toBe('Salon');
    expect(findUnit(list, 'Cuisine')).toBeNull();
    expect(listUnits(list)).toEqual(['Salon', 'Chambre']);
    expect(findUnit({ message: 'Unauthorized' })).toBeNull();
  });

  it('signale une unité dont le module Wi-Fi a perdu le cloud', () => {
    expect(unitOf({ online: false }).online).toBe(false);
  });

  it('lit les réglages du mode en cours, les températures et le Powerful', () => {
    const fan = { ...FAN, value: 'fixed', fixed: { value: 4, min: 1, max: 5 } };
    const point = pointOf({ power: 'on', operation: 'cooling', modes: withMode('cooling', { fan }) });
    expect(readUnit(point)).toEqual({
      power: true,
      mode: 'cool',
      temp: 25,
      fan: 4,
      vaneV: null,
      vaneH: null,
      powerful: false,
      roomTemp: 19.5,
      outdoorTemp: 6,
    });
    expect(readUnit(pointOf({ powerful: null, outdoor: null }))).toMatchObject({ powerful: null, outdoorTemp: null });
  });

  it('traduit l’oscillation, le flux confort et les positions fixes des volets', () => {
    const swinging = pointOf({ modes: withMode('heating', { vertical: { ...VERTICAL, value: 'swing' } }) });
    expect(readUnit(swinging)).toMatchObject({ vaneV: 'swing', vaneH: null });
    const comfort = pointOf({ modes: withMode('heating', { vertical: { ...VERTICAL, value: 'windNice' } }) });
    expect(readUnit(comfort).vaneV).toBe('auto');
    const sweeping = pointOf({ modes: withMode('heating', { horizontal: { ...HORIZONTAL, value: 'swing' } }) });
    expect(readUnit(sweeping).vaneH).toBe('swing');

    const fixed = (value: number) =>
      readUnit(
        pointOf({
          modes: withMode('heating', {
            vertical: { ...fixedVertical, value: 'fixed', fixed: { value, min: 1, max: 5 } },
          }),
        }),
      ).vaneV;
    expect([1, 3, 5].map(fixed)).toEqual([0, 2, 4]);
  });

  it('décrit ce que sait faire une unité murale courante', () => {
    expect(profileOf(unitOf())).toEqual({
      brand: 'daikin',
      model: 'FTXM35R2V1B',
      modes: ['auto', 'cool', 'dry', 'heat', 'fan'],
      fanSpeeds: 5,
      quiet: true,
      setpointRange: { heat: { min: 10, max: 31 }, cool: { min: 18, max: 31 }, auto: { min: 18, max: 30 } },
      airflow: { rows: false, cols: false, autoV: 'comfort', swingV: true, swingH: true, split: false },
    });
  });

  it('décrit une unité plus limitée : moins de modes, trois vitesses, volets fixes', () => {
    expect(profileOf(unitOf(limited))).toMatchObject({
      model: 'Daikin',
      modes: ['cool', 'dry', 'fan'],
      fanSpeeds: 3,
      quiet: false,
      setpointRange: { cool: { min: 16, max: 31 }, heat: { min: 10, max: 30 } },
      airflow: { rows: false, cols: false, autoV: null, swingV: false, swingH: false, split: false },
    });
    const vertical = {
      values: ['stop', 'swing', 'fixed', 'floorHeatingAirflow'],
      value: 'stop',
      fixed: { value: 3, min: 1, max: 5 },
    };
    expect(profileOf(unitOf({ modes: everyMode({ vertical }) })).airflow).toMatchObject({ rows: true, autoV: 'floor' });
  });
});

describe('ordres envoyés à une clim Daikin', () => {
  it('n’envoie rien quand l’appli et l’unité sont d’accord', () => {
    const point = pointOf();
    expect(patches(point, settingsFrom(point))).toEqual([]);
  });

  it('change le mode, puis la consigne de ce mode, puis allume', () => {
    const point = pointOf();
    const settings = run(
      settingsFrom(point),
      { type: 'mode', mode: 'cool' },
      { type: 'setpoint', value: 22 },
      { type: 'power', on: true },
    );
    expect(patches(point, settings)).toEqual([
      { characteristic: 'operationMode', value: 'cooling' },
      { characteristic: 'temperatureControl', path: `${COOLING}/setpoints/roomTemperature`, value: 22 },
      { characteristic: 'onOffMode', value: 'on' },
    ]);
  });

  it('règle une vitesse fixe, le mode silencieux, et se replie sur ce que l’unité sait faire', () => {
    const point = pointOf();
    const settings = settingsFrom(point);
    expect(patches(point, run(settings, { type: 'fan', fan: 4 }))).toEqual([
      { characteristic: 'fanControl', path: `${HEATING}/fanSpeed/currentMode`, value: 'fixed' },
      { characteristic: 'fanControl', path: `${HEATING}/fanSpeed/modes/fixed`, value: 4 },
    ]);
    expect(patches(point, run(settings, { type: 'fan', fan: 'quiet' }))).toEqual([
      { characteristic: 'fanControl', path: `${HEATING}/fanSpeed/currentMode`, value: 'quiet' },
    ]);

    const small = pointOf(limited);
    const smallSettings = settingsFrom(small);
    expect(patches(small, run(smallSettings, { type: 'fan', fan: 'quiet' }), 3)).toEqual([
      { characteristic: 'fanControl', path: `${COOLING}/fanSpeed/currentMode`, value: 'fixed' },
      { characteristic: 'fanControl', path: `${COOLING}/fanSpeed/modes/fixed`, value: 1 },
    ]);
    expect(patches(small, run(smallSettings, { type: 'fan', fan: 5 }), 3)).toContainEqual({
      characteristic: 'fanControl',
      path: `${COOLING}/fanSpeed/modes/fixed`,
      value: 3,
    });
  });

  it('oriente les volets selon ce que l’unité propose', () => {
    const point = pointOf();
    const settings = settingsFrom(point);
    expect(patches(point, run(settings, { type: 'vanes', v: 'swing', h: 'swing' }))).toEqual([
      { characteristic: 'fanControl', path: `${HEATING}/fanDirection/vertical/currentMode`, value: 'swing' },
      { characteristic: 'fanControl', path: `${HEATING}/fanDirection/horizontal/currentMode`, value: 'swing' },
    ]);
    expect(patches(point, run(settings, { type: 'vanes', v: 'auto', h: 'split' }))).toEqual([
      { characteristic: 'fanControl', path: `${HEATING}/fanDirection/vertical/currentMode`, value: 'windNice' },
    ]);

    const positions = pointOf({ modes: everyMode({ vertical: fixedVertical }) });
    const aimed = settingsFrom(positions);
    expect(patches(positions, run(aimed, { type: 'vanes', v: 0 }))).toEqual([
      { characteristic: 'fanControl', path: `${HEATING}/fanDirection/vertical/currentMode`, value: 'fixed' },
    ]);
    expect(patches(positions, run(aimed, { type: 'vanes', v: 4 }))).toEqual([
      { characteristic: 'fanControl', path: `${HEATING}/fanDirection/vertical/currentMode`, value: 'fixed' },
      { characteristic: 'fanControl', path: `${HEATING}/fanDirection/vertical/modes/fixed`, value: 5 },
    ]);
  });

  it('passe en Powerful natif sans toucher à la consigne ni à la ventilation', () => {
    const point = pointOf({ power: 'on' });
    const settings = run(settingsFrom(point), { type: 'powerful', on: true });
    expect(settings.powerfulUntil).toBe(NOW + POWERFUL_MAX_MS);
    expect(patches(point, settings)).toEqual([{ characteristic: 'powerfulMode', value: 'on' }]);
  });

  it('imite le Powerful quand l’unité ne le propose pas', () => {
    const point = pointOf({ power: 'on', powerful: null });
    const settings = run(settingsFrom(point), { type: 'powerful', on: true });
    expect(patches(point, settings)).toEqual([
      { characteristic: 'temperatureControl', path: `${HEATING}/setpoints/roomTemperature`, value: 31 },
      { characteristic: 'fanControl', path: `${HEATING}/fanSpeed/currentMode`, value: 'fixed' },
      { characteristic: 'fanControl', path: `${HEATING}/fanSpeed/modes/fixed`, value: 5 },
    ]);
  });

  it('garde une consigne au demi-degré réglée ailleurs', () => {
    const point = pointOf({ modes: withMode('heating', { setpoint: { value: 21.5, min: 10, max: 31 } }) });
    const settings = settingsFrom(point);
    expect(settings.setpoints.heat).toBe(22);
    expect(patches(point, settings)).toEqual([]);
    expect(patches(point, run(settings, { type: 'setpoint', value: 23 }))).toEqual([
      { characteristic: 'temperatureControl', path: `${HEATING}/setpoints/roomTemperature`, value: 23 },
    ]);
  });

  it('n’envoie pas ce que l’unité ne propose pas', () => {
    const point = pointOf(limited);
    const settings = run(settingsFrom(point), { type: 'mode', mode: 'heat' }, { type: 'vanes', v: 'swing' });
    expect(patches(point, settings, 3)).toEqual([]);
  });

  it('applique un ordre sur une copie de l’état connu', () => {
    const point = pointOf();
    const lit = applyPatch(point, { characteristic: 'onOffMode', value: 'on' });
    const cooler = applyPatch(point, {
      characteristic: 'temperatureControl',
      path: `${HEATING}/setpoints/roomTemperature`,
      value: 19,
    });
    expect(readUnit(lit).power).toBe(true);
    expect(readUnit(cooler).temp).toBe(19);
    expect(readUnit(point)).toMatchObject({ power: false, temp: 21 });
  });
});

describe('réglages faits ailleurs (télécommande, appli Onecta)', () => {
  it('reprend tout l’état de l’unité au premier relevé', () => {
    const fan = { ...FAN, value: 'fixed', fixed: { value: 2, min: 1, max: 5 } };
    const vertical = { ...VERTICAL, value: 'swing' };
    const point = pointOf({ power: 'on', operation: 'cooling', modes: withMode('cooling', { fan, vertical }) });
    expect(settingsFrom(point)).toMatchObject({
      power: true,
      mode: 'cool',
      setpoints: { heat: 21, cool: 25, auto: 23 },
      fan: 2,
      vaneV: 'swing',
      vaneH: DEFAULT_SETTINGS.vaneH,
    });
  });

  it('ne change rien quand l’unité n’a pas bougé', () => {
    const point = pointOf();
    const settings = settingsFrom(point);
    const reading = readUnit(point);
    expect(adoptChanges(settings, reading, reading, NOW)).toBe(settings);
  });

  it('adopte une consigne changée ailleurs et coupe les options de confort', () => {
    const point = pointOf({ power: 'on' });
    const settings = run(settingsFrom(point), { type: 'econoCool', on: true });
    expect(settings.econoCool).toBe(true);
    const after = applyPatch(point, {
      characteristic: 'temperatureControl',
      path: `${HEATING}/setpoints/roomTemperature`,
      value: 23,
    });
    expect(adoptChanges(settings, readUnit(point), readUnit(after), NOW)).toMatchObject({
      econoCool: false,
      setpoints: { heat: 23 },
    });
  });

  it('adopte la ventilation et les volets du mode choisi ailleurs', () => {
    const fan = { ...FAN, value: 'fixed', fixed: { value: 4, min: 1, max: 5 } };
    const point = pointOf({
      power: 'on',
      modes: withMode('cooling', { fan, vertical: { ...VERTICAL, value: 'swing' } }),
    });
    const settings = settingsFrom(point);
    const after = applyPatch(point, { characteristic: 'operationMode', value: 'cooling' });
    expect(adoptChanges(settings, readUnit(point), readUnit(after), NOW)).toMatchObject({
      mode: 'cool',
      fan: 4,
      vaneV: 'swing',
      setpoints: { cool: 25 },
    });
  });

  it('garde une position de volet quand l’unité arrête d’osciller', () => {
    const point = pointOf({ modes: withMode('heating', { vertical: { ...VERTICAL, value: 'swing' } }) });
    const settings = settingsFrom(point);
    expect(settings.vaneV).toBe('swing');
    const after = applyPatch(point, {
      characteristic: 'fanControl',
      path: `${HEATING}/fanDirection/vertical/currentMode`,
      value: 'stop',
    });
    expect(adoptChanges(settings, readUnit(point), readUnit(after), NOW).vaneV).toBe(settings.lastRow);
  });

  it('suit la fin du Powerful décidée par l’unité', () => {
    const point = pointOf({ power: 'on', powerful: 'on' });
    const settings = run(settingsFrom(point), { type: 'powerful', on: true });
    const after = applyPatch(point, { characteristic: 'powerfulMode', value: 'off' });
    expect(adoptChanges(settings, readUnit(point), readUnit(after), NOW).powerfulUntil).toBeNull();
  });

  it('suit un mode sans consigne en gardant celles des autres modes', () => {
    expect(UNIT.modes.dry.setpoint).toBeUndefined();
    expect(settingsFrom(pointOf({ operation: 'dry' }))).toMatchObject({
      mode: 'dry',
      fan: 'auto',
      setpoints: { heat: 21, cool: 25, auto: 23 },
    });
  });
});
