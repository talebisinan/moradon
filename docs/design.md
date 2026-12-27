# Design decisions

Why Moradon works the way it does. You don't need this to use it.

| Decision | Reason |
| --- | --- |
| **The type of the app is the API contract** | The [typed client](typed-client.md) reads routes, inputs and responses from it. There is no generated code that can be out of date |
| **Any validation library** | Moradon uses the [Standard Schema](https://standardschema.dev) interface, so you aren't tied to one library |
| **The database stores jobs, sessions and accounts** | Most apps already have one. So you don't have to run and back up a queue or Redis as well |
| **Transactions are found automatically** | Every query inside `database.transaction` belongs to it. If you had to pass the transaction to each function, one forgotten parameter would save data outside of it |
| **Safe by default** | [CSRF protection, timeouts and size limits](security.md) are on, because protection that has to be turned on gets forgotten |
| **A logout is immediate** | Remembering logins would save a query per request, but a stolen login would keep working for a moment. You can [turn it on](accounts.md#save-a-query-per-request) |
| **The main process runs none of your code** | So a bug in your app can't stop the process that [restarts crashed workers](clustering.md) |
| **Connections are closed when messages may be lost** | The client reconnects and loads the current state. The alternative is a page that shows old data without anyone noticing |
| **Business logic throws its own errors** | [Routes map them to status codes](error-handling.md#map-your-own-errors-to-a-status), so the logic can be tested and reused without HTTP |
| **Objects aren't reused between requests** | Reuse would be 1 to 9% faster. But a handler that keeps its context for too long would then see another user's data |
| **No required dependencies** | Less to update and fewer packages to trust. Email and shared memory each need one, only if you use them |
