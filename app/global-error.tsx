"use client";

import { GLOBAL_ERROR_CSS, GlobalErrorView } from "@/components/global-error-view";

export default function GlobalError({
	error,
	retry,
	reset,
}: {
	error: unknown;
	retry?: () => void;
	reset?: () => void;
}) {
	return (
		<html lang="en">
			<head>
				<title>LearnHarness couldn&apos;t load</title>
				<style dangerouslySetInnerHTML={{ __html: GLOBAL_ERROR_CSS }} />
			</head>
			<body>
				<GlobalErrorView error={error} retry={retry} reset={reset} />
			</body>
		</html>
	);
}
