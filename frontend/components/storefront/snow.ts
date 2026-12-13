export type MountSnow = (layer: HTMLElement) => () => void;

export function isWinter(date = new Date()): boolean {
  return [11, 0, 1].includes(date.getMonth());
}

export async function loadSnow(): Promise<MountSnow> {
  const { Snowfall } = await import("falling-snow");
  return (layer) => {
    const snow = new Snowfall({ container: layer, flake: "classic", count: 60 });
    return () => snow.destroy();
  };
}
