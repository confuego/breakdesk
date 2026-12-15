@postgres
Feature: Times in the database come from the program
  As the platform owner, I want every stored time to come from the program, in UTC, so that a scenario that sets the
  time also sets the times in the database, and no stored time is ambiguous.

  Postgres has its own clock, which a scenario can't set. A column that fills in its own time, such as with
  DEFAULT now(), would hold the real time instead.

  Scenario: Every time column is a timestamptz that the program must fill in
    Then every time column in the database is a timestamptz that the program must fill in
