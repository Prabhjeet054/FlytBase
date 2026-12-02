/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_MAP_STREETS_STYLE?: string;
  readonly VITE_MAP_STREETS_TILES?: string;
  readonly VITE_MAP_SATELLITE_TILES?: string;
  readonly VITE_MAP_GLYPHS?: string;
}
