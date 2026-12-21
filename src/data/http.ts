/** Error texts never contain the URL, because Bing puts the key into it. */
export async function requestJson<T>(service: string, url: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    const { name, cause } = error as Error & { cause?: { code?: string } };
    throw new Error(`${service}: ${name === "TimeoutError" ? "no response in 30 s" : (cause?.code ?? "the request failed")}`);
  }
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${service}: HTTP ${response.status}, the answer is not JSON`);
  }
  if (!response.ok) {
    const { error, error_description: description, Message } = data as { error?: { message?: string } | string; error_description?: string; Message?: string };
    const message = description ?? Message ?? (typeof error === "string" ? error : error?.message) ?? "";
    throw new Error(`${service}: HTTP ${response.status} ${message}`.trim());
  }
  return data as T;
}
