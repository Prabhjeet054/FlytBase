import type { CsiStreamDescriptor } from '@lir/shared';

export interface DockLocation {
  id: string;
  name: string;
  siteId: 'chemical-site';
  lat: number;
  lng: number;
  altM: number;
}

export type DroneProfileKind = 'm30t' | 'm3td' | 'tether_t1';

export interface DroneModelProfile {
  kind: DroneProfileKind;
  droneId: string;
  name: string;
  model: 'Dock Drone M30T' | 'Dock Drone M3TD' | 'Tether Drone T1';
  capabilities: string[];
  streams: CsiStreamDescriptor[];
  dock: DockLocation;
  hasBattery: boolean;
  tethered: boolean;
  maxSpeedMps: number;
  climbRateMps: number;
  maxAltitudeM: number;
  defaultCruiseAltM: number;
  fieldKeys: readonly string[];
}

export const CHEMICAL_SITE_DOCKS: Record<string, DockLocation> = {
  dockAlpha: {
    id: 'dock-alpha',
    name: 'Dock Alpha · Gate South',
    siteId: 'chemical-site',
    lat: 37.39935,
    lng: -121.90082,
    altM: 0,
  },
  dockBravo: {
    id: 'dock-bravo',
    name: 'Dock Bravo · East Road Pad',
    siteId: 'chemical-site',
    lat: 37.40015,
    lng: -121.89955,
    altM: 0,
  },
  dockTether: {
    id: 'dock-tether',
    name: 'Tether Pad T1 · West Staging',
    siteId: 'chemical-site',
    lat: 37.40005,
    lng: -121.90092,
    altM: 0,
  },
};

export const DRONE_PROFILES: readonly DroneModelProfile[] = [
  {
    kind: 'm30t',
    droneId: 'd0000001-0000-4000-8000-000000000001',
    name: 'M30T Alpha',
    model: 'Dock Drone M30T',
    capabilities: ['video.rgb', 'video.thermal', 'gimbal', 'zoom', 'rtk'],
    streams: [
      {
        streamId: 'rgb',
        kind: 'rgb',
        width: 1280,
        height: 720,
        fovHDeg: 82,
        fovVDeg: 52,
      },
      {
        streamId: 'thermal',
        kind: 'thermal',
        width: 640,
        height: 512,
        fovHDeg: 48,
        fovVDeg: 39,
      },
    ],
    dock: CHEMICAL_SITE_DOCKS.dockAlpha!,
    hasBattery: true,
    tethered: false,
    maxSpeedMps: 15,
    climbRateMps: 4,
    maxAltitudeM: 120,
    defaultCruiseAltM: 45,
    fieldKeys: [
      'battery_pct',
      'flight_mode',
      'wind_mps',
      'signal_quality',
      'rtk_fix',
      'distance_to_home_m',
    ],
  },
  {
    kind: 'm3td',
    droneId: 'd0000002-0000-4000-8000-000000000002',
    name: 'M3TD Bravo',
    model: 'Dock Drone M3TD',
    capabilities: ['video.rgb', 'video.thermal', 'gimbal', 'spotlight'],
    streams: [
      {
        streamId: 'rgb',
        kind: 'rgb',
        width: 1280,
        height: 720,
        fovHDeg: 84,
        fovVDeg: 54,
      },
      {
        streamId: 'thermal',
        kind: 'thermal',
        width: 640,
        height: 512,
        fovHDeg: 61,
        fovVDeg: 49,
      },
    ],
    dock: CHEMICAL_SITE_DOCKS.dockBravo!,
    hasBattery: true,
    tethered: false,
    maxSpeedMps: 15,
    climbRateMps: 4,
    maxAltitudeM: 120,
    defaultCruiseAltM: 50,
    fieldKeys: ['battery_pct', 'battery_voltage_v', 'satellites', 'link_dbm', 'ambient_temp_c'],
  },
  {
    kind: 'tether_t1',
    droneId: 'd0000003-0000-4000-8000-000000000003',
    name: 'Tether T1 West',
    model: 'Tether Drone T1',
    capabilities: ['video.rgb', 'gimbal', 'spotlight', 'tethered'],
    streams: [
      {
        streamId: 'rgb',
        kind: 'rgb',
        width: 1280,
        height: 720,
        fovHDeg: 78,
        fovVDeg: 48,
      },
    ],
    dock: CHEMICAL_SITE_DOCKS.dockTether!,
    hasBattery: false,
    tethered: true,
    maxSpeedMps: 15,
    climbRateMps: 4,
    maxAltitudeM: 100,
    defaultCruiseAltM: 60,
    fieldKeys: ['tether_tension_n', 'power_source', 'altitude_limit_m'],
  },
] as const;
