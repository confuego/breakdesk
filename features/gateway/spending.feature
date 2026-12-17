@postgres @db-role:gateway
Feature: What calls to Claude cost is saved and added up
  As the platform owner, I want what every call cost saved, and added up for the day and the month, so that the gateway
  can tell how much of the budget is left.

  A day and a month start at midnight UTC. Every scenario uses the gateway's own database login.

  Scenario: Nothing has been spent before the first call
    Then $0.00 has been spent today and $0.00 this month

  Scenario: The costs of several calls are added up exactly
    Given a call to Claude cost $0.10
    And a call to Claude cost $0.20
    And a call to Claude cost $0.000001
    Then $0.300001 has been spent today and $0.300001 this month

  Scenario: Yesterday's calls count towards the month, but not today
    Given the time is 2027-02-20T23:59Z
    And a call to Claude cost $4.99
    When 1 minute passes
    And a call to Claude cost $0.01
    Then $0.01 has been spent today and $5.00 this month

  Scenario: Last month's calls count towards neither
    Given the time is 2027-02-28T23:59Z
    And a call to Claude cost $4.99
    When 1 minute passes
    Then $0.00 has been spent today and $0.00 this month

  Scenario: A call dated later doesn't count until then
    Given the time is 2027-03-01T00:01Z
    And a call to Claude cost $4.99
    When the time is 2027-02-28T23:59Z
    Then $0.00 has been spent today and $0.00 this month

  Scenario: A call can't have a negative cost, which would lower the total
    Then saving a call with a negative cost is refused

  Scenario: A call can't cost far more than any real one, which could make the total too large to read
    Then saving a call that cost $1000.01 is refused

  Scenario: A call can't have a very long case ID
    Then saving a call with a case ID of 101 characters is refused
