# Room bookings

People sign up, book a room and get a reminder by email. It shows how to keep two people from booking the same room at the same time, and how to let everyone change only what is theirs.

## Run it

From the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/bookings/main.ts
```

http://localhost:3000/docs lists all routes. In another terminal, sign up:

```sh
curl -H "content-type: application/json" \
  -d '{"email":"ada@example.com"}' \
  http://localhost:3000/account/sign-up
```

The email is printed where the app runs. Take the token from its link, which is what follows the `#`:

```sh
curl -c cookies.txt -H "content-type: application/json" \
  -d '{"token":"THE TOKEN","newPassword":"a long enough password"}' \
  http://localhost:3000/account/set-password
```

Now you are logged in, and can book:

```sh
curl -b cookies.txt -H "content-type: application/json" \
  -d '{"roomId":"oak","title":"Planning",
       "startsAt":"2099-03-01T09:00:00Z","endsAt":"2099-03-01T10:00:00Z"}' \
  http://localhost:3000/bookings
```

The same command again is refused with a 409, `the room is taken at that time`.

## How it works

### No room is booked twice

Looking for other bookings and then adding one isn't enough. Two requests could both look, find nothing, and both add theirs.

So `book` in [`bookings.ts`](bookings.ts) first changes the row of the room, in the same transaction. The database lets only one transaction at a time change a row. The second one waits at that line, and when it goes on, it sees the booking of the first. [`sql-bookings.ts`](sql-bookings.ts) has the statement. This works in SQLite and PostgreSQL.

Bookings of different rooms don't wait for each other in PostgreSQL. SQLite runs all transactions one after the other.

The [test](bookings.test.ts) sends ten requests at once. One gets the room, and nine get a 409.

### Who may do what

In [`create-app.ts`](create-app.ts), `accounts.required` stands before the bookings, so all of their routes need a login. They get the user from `c.get("user")`.

Whether someone may cancel a booking is a rule, so it is in [`bookings.ts`](bookings.ts) and not in the route. It throws `NotYours`, and `.onError(NotYours, 403)` in [`routes.ts`](routes.ts) says what that is over HTTP.

### The reminder

[`reminder.ts`](reminder.ts) adds a job that runs 15 minutes before the start. It is added in the transaction of the booking, so there is never one without the other.

The job isn't removed when somebody cancels. It looks for the booking when it runs, and does nothing if it is gone. That is simpler, and also right if the booking is cancelled in the last second.

## Read more

- [Accounts](../../docs/accounts.md)
- [Transactions](../../docs/database.md#transactions)
- [Jobs](../../docs/jobs.md)
