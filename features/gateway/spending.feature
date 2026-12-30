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
    And a call to Claude cost $0.02
    Then $0.02 has been spent today and $5.01 this month

  Scenario: Last month's calls count towards last month only
    Given the time is 2027-02-10T12:00Z
    And a call to Claude cost $2.00
    And the time is 2027-02-28T23:59Z
    And a call to Claude cost $4.99
    When 1 minute passes
    Then $0.00 has been spent today and $0.00 this month
    And $6.99 was spent last month

  Scenario: A call dated later doesn't count until then
    Given the time is 2027-03-01T00:01Z
    And a call to Claude cost $4.99
    When the time is 2027-02-28T23:59Z
    Then $0.00 has been spent today and $0.00 this month
    When 2 minutes pass
    Then $4.99 has been spent today and $4.99 this month

  Scenario: A call can't have a negative cost, which would lower the total
    Then saving a call with a negative cost is refused

  Scenario: A total too large to read exactly fails, rather than being rounded
    Then adding up calls that together could cost over $9 billion fails

  # A call is saved before Claude is asked, so one that's cut off is never missing from the total.

  Scenario: A call in progress counts as the most it could cost
    Given a call to Claude has started that could cost up to $0.50
    Then $0.50 has been spent today and $0.50 this month

  Scenario: Once Claude answers, only the real cost counts
    Given a call to Claude has started that could cost up to $0.50
    When Claude answers, and the call really cost $0.03
    Then $0.03 has been spent today and $0.03 this month

  Scenario: A call that Claude's API rejects costs nothing
    Given a call to Claude has started that could cost up to $0.50
    Then $0.50 has been spent today and $0.50 this month
    When Claude's API rejects the call
    Then $0.00 has been spent today and $0.00 this month

  # An error from Claude's API doesn't say what the call cost.
  Scenario: A call still counts as the most it could cost when Claude's API fails
    Given a call to Claude has started that could cost up to $0.50
    When Claude's API fails during the call
    Then $0.50 has been spent today and $0.50 this month

  # The gateway sees some token counts before an answer breaks off. The cost of those alone would be too low.
  Scenario: A failed call isn't counted at the cost of the part of the answer that arrived
    Given a call to Claude has started that could cost up to $0.50
    When Claude's API fails during the call
    And the gateway then tries to save $0.03, the cost of the part that arrived
    Then $0.50 has been spent today and $0.50 this month

  Scenario: A call the gateway gave up on counts as the most it could cost, until its real cost turns up
    Given a call to Claude has started that could cost up to $0.50
    When the gateway gives up on the call
    Then $0.50 has been spent today and $0.50 this month
    When Claude answers, and the call really cost $0.03
    Then $0.03 has been spent today and $0.03 this month

  Scenario: When the gateway saves an answer again after losing its connection, it counts once
    Given a call to Claude has started that could cost up to $0.50
    When Claude answers, and the call really cost $0.03
    Then $0.03 has been spent today and $0.03 this month
    When the gateway saves the same answer again
    Then $0.03 has been spent today and $0.03 this month

  Scenario: When the gateway tries again while its first save is still running, the answer counts once
    Given a call to Claude has started that could cost up to $0.50
    When the gateway saves twice at once that the call really cost $0.03
    Then $0.03 has been spent today and $0.03 this month

  Scenario: A call counts on the day it started, even if Claude answers the next day
    Given the time is 2027-02-20T23:59Z
    And a call to Claude has started that could cost up to $0.50
    When 2 minutes pass
    And Claude answers, and the call really cost $0.03
    Then $0.00 has been spent today and $0.03 this month

  Scenario: A bug in the gateway can't save a finished call as free
    Given a call to Claude has started that could cost up to $0.50
    Then saving that the finished call cost nothing is refused
    And saving that the finished call had a negative cost is refused
    And $0.50 has been spent today and $0.50 this month

  Scenario: A bug in the gateway can't save a finished call without its token counts
    Given a call to Claude has started that could cost up to $0.50
    Then saving the finished call without its output tokens is refused
    And $0.50 has been spent today and $0.50 this month
