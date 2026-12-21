@postgres
Feature: Rows read back as their generated types say
  As a developer, I want what a query returns to match the table types generated from the migrations, so that code
  that type-checks also works when it runs.

  The generated types follow what each data package says its connection returns, such as a number for a bigint.
  The generator can't see the connection itself, so these scenarios read back a row with every kind of column.

  Scenario: An order reads back with the values it was saved with
    Then a saved order reads back with the same values, as the same types

  Scenario: A request to Claude reads back with the values it was saved with
    Then a saved and finished request reads back with the same values, as the same types
