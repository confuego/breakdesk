@postgres
Feature: The analyst sees why filled shares did not reach client accounts
  A 10,000-share order filled, but only 9,400 shares reached client accounts.
  Before investigating, the analyst needs the gap and every rejected allocation in one place.

  Scenario: An allocation rejected for an unknown account leaves shares unallocated
    Given an order filled 10,000 shares
    And 9,400 shares were allocated to a client account
    And 600 shares were rejected for an unknown account
    When the analyst looks up the allocations for the order
    Then 9,400 of 10,000 shares are allocated
    And 600 shares are unallocated
    And the rejection names the unknown account with reason "unknown account"

  Scenario: A fully allocated order shows no gap
    Given an order filled 500 shares
    And 500 shares were allocated to a client account
    When the analyst looks up the allocations for the order
    Then 500 of 500 shares are allocated
    And 0 shares are unallocated
    And there are no rejected allocations

  Scenario: Looking up an order that doesn't exist says so
    When the analyst looks up the allocations for an order that doesn't exist
    Then the analyst is told the order was not found

  # The MCP server connects as oms_mcp, which may only read what migrations granted it.
  @db-seed:./rejected-allocation @db-role:oms_mcp
  Scenario: The MCP server's role can look up allocations but not change them
    When the analyst looks up the allocations for the order
    Then 9,400 of 10,000 shares are allocated
    And recording another allocation for the order is refused
