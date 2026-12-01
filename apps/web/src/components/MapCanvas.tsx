import { Icon } from './Icon';

const contours = [
  'M-20 112C72 79 82 183 177 164S291 81 371 128s89 88 199 36',
  'M-25 145C73 107 99 218 188 193S300 112 379 154s94 84 207 29',
  'M-35 181C75 142 111 253 203 226S314 145 392 185s101 81 205 23',
  'M-30 221C72 177 126 288 218 258S326 177 408 219s104 76 192 14',
  'M-25 260C70 216 141 324 236 293S340 213 425 257s106 69 175 6',
  'M58 25c25 87 85 81 75 153s-37 88 12 137 84 46 77 113',
  'M303-24c-16 76 49 90 34 159s-67 106-23 165 91 61 74 126',
  'M460-20c-18 83 54 94 36 162s-77 108-29 167 92 66 77 124',
];

export default function MapCanvas() {
  return (
    <div className="map-canvas">
      <div className="map-graticule" />
      <svg
        className="map-contours"
        viewBox="0 0 540 440"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        {contours.map((contour) => (
          <path d={contour} key={contour} />
        ))}
        <path
          className="map-river"
          d="M-20 345c72-65 117-37 167-89s58-92 115-87 60 49 113 40 77-73 185-63"
        />
        <path className="map-road" d="M60 440c31-97 46-126 130-157s108-25 149-88 63-98 123-135" />
      </svg>
      <div className="map-sector-label">
        SEARCH SECTOR 03 <span>ACTIVE</span>
      </div>
      <div className="map-distance distance-one">0.5 km</div>
      <div className="map-distance distance-two">1 km</div>
      <span className="map-coordinate coordinate-top">34°08′18″ N</span>
      <span className="map-coordinate coordinate-bottom">117°43′16″ W</span>
      <div className="map-boundary">
        <span className="boundary-point boundary-point-a" />
        <span className="boundary-point boundary-point-b" />
        <span className="boundary-point boundary-point-c" />
        <span className="boundary-point boundary-point-d" />
      </div>
      <div className="map-waypoint waypoint-alpha">
        <span className="waypoint-pulse">
          <Icon name="people" size={16} />
        </span>
        <span>TEAM ALPHA</span>
      </div>
      <div className="map-waypoint waypoint-bravo">
        <span className="waypoint-pulse waypoint-bravo-icon">
          <Icon name="people" size={15} />
        </span>
        <span>TEAM BRAVO</span>
      </div>
      <div className="map-waypoint waypoint-drone">
        <span className="waypoint-pulse waypoint-drone-icon">
          <Icon name="drone" size={16} />
        </span>
        <span>
          UAV 02 <i>LIVE</i>
        </span>
      </div>
      <div className="map-center-crosshair">
        <span>+</span>
      </div>
      <div className="map-attribution">FIELD/LINK · TOPOGRAPHIC VIEW</div>
    </div>
  );
}
