export const MAP_CONTEXT_ACTIONS = [
  { id: 'mark', label: 'Mark this place' },
  { id: 'here', label: 'I am here' },
  { id: 'look', label: 'Ask drone to look here' },
  { id: 'share', label: 'Share this point' },
] as const;

export type MapContextAction = (typeof MAP_CONTEXT_ACTIONS)[number]['id'];
