import { describe, expect, it } from 'vitest';
import { DAIKIN_PROFILE, type DaikinTarget } from './daikin';
import { classicParams, classicProfile, decodeName, parseFields, readClassic } from './daikinClassic';

const CONTROL =
  'ret=OK,pow=1,mode=4,adv=,stemp=21.0,shum=0,dt1=22.0,dt2=M,dt3=24.0,dt4=21.0,dt5=21.0,dt7=22.0,' +
  'dh1=AUTO,dh2=50,dh3=0,dh4=0,dh5=0,dh7=AUTO,f_rate=5,f_dir=1,dfr1=A,dfr2=A,dfr3=B,dfr4=5,dfr6=3,dfr7=A';
const SENSORS = 'ret=OK,htemp=19.5,hhum=-,otemp=-2.0,err=0,cmpfreq=36';
const MODEL = 'ret=OK,model=0000,type=N,en_frate=1,en_fdir=1,s_fdir=1,hmlmt_l=10.0';

const control = (changes: Record<string, string> = {}) => ({ ...parseFields(CONTROL), ...changes });

const target = (changes: Partial<DaikinTarget> = {}): DaikinTarget => ({
  power: true,
  mode: 'heat',
  temp: 22,
  fan: 'auto',
  vaneV: 'swing',
  vaneH: 2,
  ...changes,
});

describe('protocole classique : lecture', () => {
  it('découpe une réponse clé=valeur, même avec une virgule dans une valeur', () => {
    expect(parseFields('ret=OK,ssid1=Box,maison,radio1=-52\n')).toEqual({
      ret: 'OK',
      ssid1: 'Box,maison',
      radio1: '-52',
    });
    expect(parseFields('ret=PARAM NG')).toEqual({ ret: 'PARAM NG' });
    expect(decodeName('%53%61%6c%6f%6e')).toBe('Salon');
    expect(decodeName('%E9%ZZ')).toBe('%E9%ZZ');
  });

  it('lit marche, mode, consigne, ventilation, oscillation et capteurs', () => {
    const unit = readClassic(control(), parseFields(SENSORS));
    expect(unit.reading).toEqual({
      power: true,
      mode: 'heat',
      temp: 21,
      fan: 3,
      vaneV: 'swing',
      vaneH: null,
      roomTemp: 19.5,
      outdoorTemp: -2,
    });
    expect(unit.setpoints).toEqual({ auto: 22, cool: 24, heat: 21 });
    expect(unit.operating).toBe(true);
  });

  it('reconnaît les trois codes du mode auto et les modes sans consigne', () => {
    for (const code of ['0', '1', '7']) expect(readClassic(control({ mode: code }), {}).reading.mode).toBe('auto');
    const dry = readClassic(control({ mode: '2', stemp: 'M', f_rate: 'A' }), {}).reading;
    expect(dry).toMatchObject({ mode: 'dry', temp: null, fan: null });
    const fan = readClassic(control({ mode: '6', stemp: '--', f_rate: 'B', f_dir: '3' }), {}).reading;
    expect(fan).toMatchObject({ mode: 'fan', temp: null, fan: 'quiet', vaneV: 'swing', vaneH: 'swing' });
    expect(readClassic(control({ mode: '9' }), {}).reading).toMatchObject({ mode: null, temp: null });
  });

  it('distingue un compresseur au repos et des capteurs absents', () => {
    expect(readClassic(control(), parseFields('ret=OK,htemp=20.0,otemp=-,cmpfreq=999')).operating).toBe(false);
    expect(readClassic(control(), parseFields('ret=OK,htemp=20.0,cmpfreq=0')).operating).toBe(false);
    const silent = readClassic(control(), {});
    expect(silent.operating).toBeNull();
    expect(silent.reading).toMatchObject({ roomTemp: null, outdoorTemp: null });
  });

  it('déduit de get_model_info la ventilation, les axes d’oscillation et le minimum en chauffage', () => {
    const profile = classicProfile(control(), parseFields(MODEL));
    expect(profile).toMatchObject({ brand: 'daikin', fanSpeeds: 5, quiet: true });
    expect(profile.airflow).toMatchObject({ rows: false, cols: false, autoV: false, swingV: true, swingH: false });
    expect(profile.setpointRange.heat).toEqual({ min: 10, max: 30 });

    const both = classicProfile(control(), parseFields('ret=OK,s_fdir=3,hmlmt_l=16.0'));
    expect(both.airflow).toMatchObject({ swingV: true, swingH: true });
    expect(both.setpointRange.heat.min).toBe(16);
    expect(classicProfile(control(), {}).airflow).toMatchObject({ swingV: true, swingH: true });

    const bare = classicProfile(control(), parseFields('ret=OK,en_frate=0,en_fdir=0,hmlmt_l=42'));
    expect(bare).toMatchObject({ fanSpeeds: 0, quiet: false });
    expect(bare.airflow).toMatchObject({ swingV: false, swingH: false });
    expect(bare.setpointRange.heat.min).toBe(10);
  });
});

describe('protocole classique : ordres', () => {
  const profile = classicProfile(control(), parseFields(MODEL));

  it('envoie les six réglages, avec la consigne du mode et l’oscillation verticale', () => {
    expect(classicParams(control(), target(), profile)).toEqual({
      pow: '1',
      mode: '4',
      stemp: '22',
      shum: '0',
      f_rate: 'A',
      f_dir: '1',
    });
    expect(classicParams(control(), target({ power: false, mode: 'cool', temp: 25, fan: 4 }), profile)).toMatchObject({
      pow: '0',
      mode: '3',
      stemp: '25',
      f_rate: '6',
    });
  });

  it('garde le code auto de l’unité et ses consignes mémorisées en déshumidification et ventilation', () => {
    expect(classicParams(control({ mode: '7' }), target({ mode: 'auto', temp: 23 }), profile)).toMatchObject({
      mode: '7',
      stemp: '23',
      shum: 'AUTO',
    });
    expect(classicParams(control(), target({ mode: 'auto', temp: 23 }), profile).mode).toBe('1');
    expect(classicParams(control(), target({ mode: 'dry', temp: null, fan: 5 }), profile)).toMatchObject({
      mode: '2',
      stemp: 'M',
      shum: '50',
      f_rate: 'A',
    });
    const fan = classicParams(control(), target({ mode: 'fan', temp: null, fan: 'quiet' }), profile);
    expect(fan).toMatchObject({ mode: '6', stemp: '--', shum: '0', f_rate: 'B' });
  });

  it('n’allume jamais un axe ni une vitesse que l’unité ne propose pas', () => {
    const swinging = target({ vaneV: 2, vaneH: 'swing' });
    expect(classicParams(control({ f_dir: '0' }), swinging, profile).f_dir).toBe('0');
    const full = classicProfile(control(), parseFields('ret=OK,s_fdir=3'));
    expect(classicParams(control({ f_dir: '0' }), swinging, full).f_dir).toBe('2');
    const bare = classicProfile(control(), parseFields('ret=OK,en_frate=0,en_fdir=0'));
    expect(classicParams(control({ f_dir: '3' }), target({ fan: 2, vaneV: 1 }), bare)).toMatchObject({
      f_rate: '5',
      f_dir: '3',
    });
    const withoutFields = { pow: '0', mode: '4', stemp: '21.0', shum: '0' };
    expect(classicParams(withoutFields, target(), DAIKIN_PROFILE)).toEqual({
      pow: '1',
      mode: '4',
      stemp: '22',
      shum: '0',
    });
  });
});
