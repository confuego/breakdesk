// Steps that set the time a scenario runs at, for any feature. Code under test that reads the time takes a `now`
// function (see AGENTS.md), and steps pass it `() => world.now()`, so it sees the scenario's time. Vitest's fake
// clock can't do this: it moves Date, but not Temporal.Now.
import { Given, When } from '../steps.ts';

Given('the time is {time}', (world, time) => {
  world.clock = Temporal.Instant.from(time);
});

// From the time the scenario set, or from the real time if it set none.
When('{int} day(s) pass(es)', (world, days) => {
  world.clock = world.now().add({ hours: days * 24 });
});
