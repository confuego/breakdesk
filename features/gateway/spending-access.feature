@postgres
Feature: Only the gateway can save what calls to Claude cost, and it can't rewrite it
  As the platform owner, I want each database login to reach only what its service needs, so that a stolen login can't
  hide spending or read the orders.

  @db-role:gateway
  Scenario: The gateway's login can't change or delete what a call cost
    Given a call to Claude cost $0.10
    Then changing what the call cost is refused
    And deleting the call is refused

  @db-role:gateway
  Scenario: The gateway's login can't choose a call's ID, which would stop a later call being saved
    Then saving a call with an ID of its own choosing is refused

  @db-role:gateway
  Scenario: The gateway's login can't read who made a call, what it was for or the tokens it used
    Then it can read nothing about a call except its ID, status, cost and time

  @db-seed:filled-order @db-role:gateway
  Scenario: The gateway's login can't see the orders
    Then looking up the allocations for the order is refused

  @db-role:oms_mcp
  Scenario: The MCP server's login can't see or add spending
    Then looking up what has been spent is refused
    And saving what a call cost is refused
