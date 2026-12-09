/** Keep a failing feature service from incorrectly declaring a verified account deleted. */
export function learningServiceError(failure: unknown, fallback: string): string {
  if (failure instanceof Error) {
    if ('status' in failure && failure.status === 403 &&
        failure.message.trim().toLowerCase() === 'the signed-in account no longer exists') {
      return 'Recommendations and study plan are unavailable. Contact support if this continues.';
    }
    return failure.message;
  }
  return fallback;
}
