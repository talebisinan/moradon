import { log, withLogDetails } from "../log.ts";
import { type MaybePromise, then } from "../maybe-promise.ts";
import { pathOf } from "../request.ts";

type Answer = (request: Request, server: Bun.Server<any>) => MaybePromise<Response | undefined>;

const ID_HEADER = "x-request-id";
const ID = /^[\w-]{1,64}$/;

/**
 * Logs each request once it is answered. All messages in between get its id, which comes from the proxy if that
 * sends one. The answer has it too, so that a user can report it.
 */
export function logged(answer: Answer): Answer {
  return (request, server) => {
    const start = performance.now();
    const givenId = request.headers.get(ID_HEADER);
    const requestId = givenId && ID.test(givenId) ? givenId : crypto.randomUUID();
    const { method } = request;
    return withLogDetails({ requestId }, () =>
      then(answer(request, server), (response) => {
        response?.headers.set(ID_HEADER, requestId);
        const ms = Number((performance.now() - start).toFixed(1));
        log.info(`${method} ${pathOf(request)}`, { status: response?.status ?? 101, ms });
        return response;
      }),
    );
  };
}
