@postgres
Feature: Only the gateway can save what calls to Claude cost, and it can do little else
  As the platform owner, I want each database login to reach only what its service needs, so that a login can't
  reach data its service doesn't need.

  @db-role:gateway
  Scenario: The gateway's login can't delete a call that has finished
    Given a call to Claude cost $0.10
    Then deleting the call is refused

  @db-role:gateway
  Scenario: The gateway's login can't delete a call in progress
    Given a call to Claude has started that could cost up to $0.10
    Then deleting the call is refused

  @db-role:gateway
  Scenario: The gateway's login can't move a call to another agent, case, model or day
    Then changing who made the call, its case, its model or its time is refused

  @db-role:gateway
  Scenario: The gateway's login can't save a call that has already finished, which would skip counting it at its most
    Then saving a new call as already finished is refused

  @db-role:gateway
  Scenario: The gateway's login can't choose a call's ID, which would stop a later call being saved
    Then saving a call with an ID of its own choosing is refused

  @db-role:gateway
  Scenario: The gateway's login can't read who made a call, what it was for or the tokens it used
    Then it can read nothing about a call except its ID, status, cost and time
    And reading a whole call back is refused

  @db-seed:filled-order @db-role:gateway
  Scenario: The gateway's login can't see the orders
    Then looking up the allocations for the order is refused

  @db-role:oms_mcp
  Scenario: The MCP server's login can't see or add spending
    Then looking up what has been spent is refused
    And saving what a call cost is refused
