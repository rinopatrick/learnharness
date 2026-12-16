import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const isDesktop = () => Boolean(window.lh?.platform);
const onServer = () => false;

export function useDesktopModules() {
	return useSyncExternalStore(subscribe, isDesktop, onServer);
}
