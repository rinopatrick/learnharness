import * as T from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export interface LabelEntry {
	el: HTMLSpanElement;
	anchor: T.Vector3;
	visible: boolean;
}

export interface SceneBuildContext {
	scene: T.Scene;
	camera: T.PerspectiveCamera;
	controls: OrbitControls;
	directional: T.DirectionalLight;
	poses: Record<string, [T.Vector3, T.Vector3]>;
	mesh(geometry: T.BufferGeometry, material: T.Material, x?: number, y?: number, z?: number): T.Mesh;
	sphere(r: number, color: number, luminous?: boolean): T.Mesh;
	addLabel(text: string, x?: number, y?: number, z?: number): LabelEntry;
	onDispose(fn: () => void): void;
}

export type SceneDrawFn = (simTime: number, currentView: string, dt: number, playing: boolean, speed: number) => void;
