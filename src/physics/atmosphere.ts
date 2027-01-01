/** International Standard Atmosphere, up to the lower stratosphere. */

const SEA_TEMPERATURE = 288.15;
const LAPSE = 0.0065;
const TROPOPAUSE = 11000;
const GAS = 287.053;
export const SEA_DENSITY = 1.225;

export function temperature(altitude: number): number {
  return SEA_TEMPERATURE - LAPSE * Math.min(Math.max(altitude, 0), TROPOPAUSE);
}

/** Air density in kg/m3. */
export function density(altitude: number): number {
  const h = Math.max(altitude, 0);
  const rho = SEA_DENSITY * (temperature(h) / SEA_TEMPERATURE) ** 4.25588;
  return h > TROPOPAUSE ? rho * Math.exp(-(h - TROPOPAUSE) / 6341.6) : rho;
}

export function speedOfSound(altitude: number): number {
  return Math.sqrt(1.4 * GAS * temperature(altitude));
}

export function machNumber(speed: number, altitude: number): number {
  return speed / speedOfSound(altitude);
}
