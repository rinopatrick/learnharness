export const radius = 3.5, earthRadius = 0.19, moonRadius = 0.052;

// Parallel sunlight along +X. Longitude zero is conjunction at the high
// point of the inclined orbit. Radii and distances are diagrammatic.
export function orbit(inclination: number, position: number) {
	const i = inclination * Math.PI / 180, angle = position * Math.PI / 180;
	const x = -radius * Math.cos(angle) * Math.cos(i);
	const y = radius * Math.cos(angle) * Math.sin(i);
	const z = radius * Math.sin(angle);
	const hits = x < 0 && Math.hypot(y, z) < earthRadius + moonRadius;
	return { x, y, z, hits, illuminated: (1 + x / radius) / 2 };
}

export function advanceOrbitPosition(position: number, dtSeconds: number, speed: number, degreesPerSecond = 30) {
	const next = (position + dtSeconds * degreesPerSecond * speed) % 360;
	return next < 0 ? next + 360 : next;
}
