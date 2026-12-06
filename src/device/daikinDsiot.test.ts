import { describe, expect, it } from 'vitest';
import { DAIKIN_PROFILE, type DaikinTarget } from './daikin';
import {
  ADAPTER,
  INDOOR,
  OUTDOOR,
  STATUS_REQUEST,
  acknowledged,
  answersStatus,
  dsiotWrite,
  readDsiot,
  responseCode,
  temperatureHex,
  type DsiotNode,
} from './daikinDsiot';

const leaf = (pn: string, pv: unknown): DsiotNode => ({ pn, pv });

function status(settings: DsiotNode[], { power = '01', outdoor = '1C00', extra = [] as DsiotNode[] } = {}) {
  return {
    responses: [
      {
        fr: INDOOR,
        rsc: 2000,
        pc: {
          pn: 'dgc_status',
          pch: [
            {
              pn: 'e_1002',
              pch: [
                { pn: 'e_A002', pch: [leaf('p_01', power)] },
                { pn: 'e_3001', pch: settings },
                { pn: 'e_A00B', pch: [leaf('p_01', '15'), leaf('p_02', '3c')] },
                ...extra,
              ],
            },
          ],
        },
      },
      {
        fr: OUTDOOR,
        rsc: 2000,
        pc: {
          pn: 'dgc_status',
          pch: [
            {
              pn: 'e_1003',
              pch: [
                { pn: 'e_A00D', pch: [leaf('p_01', outdoor)] },
                { pn: 'e_2006', pch: [leaf('p_01', '01')] },
              ],
            },
          ],
        },
      },
      { fr: ADAPTER, rsc: 2000, pc: { pn: 'adp_i', pch: [leaf('mac', 'a0b1c2d3e4f5'), leaf('ver', '3_12_3')] } },
    ],
  };
}

const HEATING = [
  leaf('p_01', '0100'),
  leaf('p_02', '30'),
  leaf('p_03', '2a'),
  leaf('p_1D', '2C'),
  leaf('p_0A', '0700'),
  leaf('p_09', '0B00'),
  leaf('p_07', '0F000000'),
  leaf('p_08', '000000'),
];

const target = (changes: Partial<DaikinTarget> = {}): DaikinTarget => ({
  power: true,
  mode: 'heat',
  temp: 22,
  fan: 'auto',
  vaneV: 'swing',
  vaneH: 2,
  ...changes,
});

const settingsOf = (payload: ReturnType<typeof dsiotWrite>): DsiotNode[] =>
  payload?.requests[0].pc?.pch?.[0].pch?.find((node) => node.pn === 'e_3001')?.pch ?? [];

describe('protocole dsiot : lecture', () => {
  it('demande les trois blocs d’état en une requête', () => {
    expect(STATUS_REQUEST.requests.map((request) => [request.op, request.to])).toEqual([
      [2, `${INDOOR}?filter=pv,pt,md`],
      [2, `${OUTDOOR}?filter=pv,pt,md`],
      [2, ADAPTER],
    ]);
  });

  it('décode marche, mode, consignes, ventilation, oscillation et capteurs', () => {
    const { unit, mac, firmware } = readDsiot(status(HEATING));
    expect(unit.reading).toEqual({
      power: true,
      mode: 'heat',
      temp: 21,
      fan: 5,
      vaneV: 'swing',
      vaneH: null,
      roomTemp: 21,
      outdoorTemp: 14,
    });
    expect(unit.setpoints).toEqual({ cool: 24, heat: 21, auto: 22 });
    expect(unit.operating).toBe(true);
    expect([mac, firmware]).toEqual(['A0B1C2D3E4F5', '3.12.3']);
  });

  it('lit une température extérieure négative et une unité à l’arrêt', () => {
    const { unit } = readDsiot(status(HEATING, { power: '00', outdoor: 'F8FF' }));
    expect(unit.reading).toMatchObject({ power: false, mode: 'heat', outdoorTemp: -4 });
  });

  it('déduit de l’état les réglages que l’unité propose', () => {
    expect(readDsiot(status(HEATING)).profile).toMatchObject({
      fanSpeeds: 5,
      quiet: true,
      airflow: { swingV: true, swingH: true, autoV: false, rows: false, cols: false },
    });
    const bare = readDsiot(status([leaf('p_01', '0500'), leaf('p_22', '000000')]));
    expect(bare.unit.reading).toMatchObject({ mode: 'dry', temp: null, fan: null, vaneV: null });
    expect(bare.profile).toMatchObject({ fanSpeeds: 0, quiet: false, airflow: { swingV: true, swingH: false } });
  });

  it('refuse un état sans marche et tolère un mode inconnu', () => {
    expect(() => readDsiot({ responses: [] })).toThrow();
    expect(() => readDsiot({ responses: [{ fr: INDOOR, pc: { pn: 'dgc_status' } }] })).toThrow();
    const odd = readDsiot(status([leaf('p_01', '0900'), leaf('p_02', '30')])).unit.reading;
    expect(odd).toMatchObject({ mode: null, temp: null, fan: null });
    expect(answersStatus(status(HEATING))).toBe(true);
    expect(answersStatus({ responses: [{ fr: ADAPTER, pc: { pn: 'adp_i' } }] })).toBe(false);
    expect(answersStatus('Not Found')).toBe(false);
  });
});

describe('protocole dsiot : ordres', () => {
  it('écrit seulement ce qui change, dans le bloc du mode courant', () => {
    const payload = dsiotWrite(['temp'], target({ temp: 23 }), DAIKIN_PROFILE);
    expect(payload?.requests).toHaveLength(1);
    expect(payload?.requests[0]).toMatchObject({ op: 3, to: INDOOR, pc: { pn: 'dgc_status' } });
    expect(payload?.requests[0].pc?.pch?.[0].pn).toBe('e_1002');
    expect(settingsOf(payload)).toEqual([leaf('p_03', '2e')]);
    expect(dsiotWrite([], target(), DAIKIN_PROFILE)).toBeNull();
  });

  it('allume l’unité sans toucher au reste', () => {
    const payload = dsiotWrite(['power'], target(), DAIKIN_PROFILE);
    expect(payload?.requests[0].pc?.pch?.[0].pch).toEqual([{ pn: 'e_A002', pch: [leaf('p_01', '01')] }]);
  });

  it('change de mode avec consigne, ventilation et volets du nouveau mode', () => {
    const payload = dsiotWrite(
      ['power', 'mode'],
      target({ mode: 'cool', temp: 25.5, fan: 'quiet', vaneH: 'swing' }),
      DAIKIN_PROFILE,
    );
    const indoor = payload?.requests[0].pc?.pch?.[0].pch ?? [];
    expect(indoor[0]).toEqual({ pn: 'e_A002', pch: [leaf('p_01', '01')] });
    expect(settingsOf(payload)).toEqual([
      leaf('p_01', '0200'),
      leaf('p_02', '33'),
      leaf('p_09', '0B00'),
      leaf('p_05', '0F0000'),
      leaf('p_06', '0F0000'),
    ]);
  });

  it('respecte ce que l’unité ne propose pas', () => {
    const vertical = { ...DAIKIN_PROFILE, airflow: { ...DAIKIN_PROFILE.airflow, swingH: false } };
    expect(settingsOf(dsiotWrite(['vaneV', 'vaneH'], target({ vaneV: 1, vaneH: 'swing' }), vertical))).toEqual([
      leaf('p_07', '000000'),
    ]);
    const noFan = { ...DAIKIN_PROFILE, fanSpeeds: 0, quiet: false };
    expect(dsiotWrite(['fan'], target({ fan: 3 }), noFan)).toBeNull();
    expect(settingsOf(dsiotWrite(['mode'], target({ mode: 'dry', temp: null, fan: 4 }), DAIKIN_PROFILE))).toEqual([
      leaf('p_01', '0500'),
      leaf('p_22', '0F0000'),
      leaf('p_23', '000000'),
    ]);
  });

  it('encode la consigne en demi-degrés et lit l’accusé de réception', () => {
    expect([temperatureHex(10), temperatureHex(21), temperatureHex(30)]).toEqual(['14', '2a', '3c']);
    expect(acknowledged({ responses: [{ fr: INDOOR, rsc: 2004 }] })).toBe(true);
    expect(acknowledged({ responses: [{ fr: INDOOR, rsc: 4000 }] })).toBe(false);
    expect(responseCode({ responses: [{ fr: OUTDOOR, rsc: 2004 }] })).toBeNull();
    expect(responseCode(null)).toBeNull();
  });
});
