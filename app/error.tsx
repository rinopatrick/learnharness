"use client";

import { useEffect } from "react";
import { RouteErrorView } from "@/components/resilience-screens";

export default function AppError({
	error,
	retry,
	reset,
}: {
	error: unknown;
	retry?: () => void;
	reset?: () => void;
}) {
	useEffect(() => {
		console.error(error);
	}, [error]);

	const handleRetry = () => {
		if (typeof retry === "function") {
			retry();
			return;
		}
		if (typeof reset === "function") {
			reset();
			return;
		}
		window.location.reload();
	};

	return <RouteErrorView error={error} onRetry={handleRetry} />;
}
