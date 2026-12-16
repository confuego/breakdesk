@gateway
Feature: The gateway refuses calls that are too large
  As the platform owner, I want to set the largest call agents can make, so that a few huge calls can't use up the
  gateway's memory: it holds each call in memory while it checks it.

  The budget file sets one size for every model. A model can have its own, which replaces it.

  Scenario: A call of the largest size is passed on
    Given the budget file takes calls of up to "8" MB
    And the gateway is running
    When an agent sends a call of 8 MB
    Then the agent gets Claude's answer

  Scenario: A larger call is refused, and Claude is never called
    Given the budget file takes calls of up to "8" MB
    And the gateway is running
    When an agent sends a call of 9 MB
    Then the agent is refused with status 413: The call is over 8 MB
    And Claude was not called
    And the gateway logs a warning: Refused a call that's too large

  Scenario: A model's own size can be larger than the one for every model
    Given the budget file takes calls of up to "1" MB
    And the budget file takes calls of up to "3" MB for the model
    And the gateway is running
    When an agent sends a call of 2 MB
    Then the agent gets Claude's answer

  Scenario: A model's own size can be smaller than another model's
    Given the budget file takes calls of up to "1" MB for the model
    And another model takes calls of up to "3" MB
    And the gateway is running
    When an agent sends a call of 2 MB
    Then the agent is refused with status 413: The call is over 1 MB, the most the gateway takes for this model
    And Claude was not called
    And the gateway logs a warning: Refused a call that's too large

  # A Scenario Outline is a scenario run once for each row of its Examples table, with <size> and <problem> replaced by
  # that row's values.
  Scenario Outline: The gateway refuses to start with a size that makes no sense
    Given the budget file takes calls of up to "<size>" MB
    When the gateway starts
    Then it refuses to start, saying: <problem>

    Examples:
      | size | problem                                               |
      |      | max_call_mb must be a whole number of MB from 1 to 128 |
      | 0    | max_call_mb must be a whole number of MB from 1 to 128 |
      | 129  | max_call_mb must be a whole number of MB from 1 to 128 |
      | 1.5  | max_call_mb must be a whole number of MB from 1 to 128 |
      | lots | max_call_mb must be a whole number of MB from 1 to 128 |

  Scenario: The gateway refuses to start without a size
    Given the budget file doesn't say how large a call can be
    When the gateway starts
    Then it refuses to start, saying: the budget file must set max_call_mb
