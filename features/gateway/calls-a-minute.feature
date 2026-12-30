@gateway
Feature: Each agent may make only so many calls a minute
  As the platform owner, I want to limit how many calls each agent makes in a minute, so that one agent sending calls
  in a loop can't crowd out the others.

  The budget file sets one limit for every agent. Over it, the agent is refused and told how many seconds to wait, and
  Anthropic's SDK waits that long and tries again by itself. The limit is checked before the call is read, and the
  calls it refuses count too, until the minute is up.

  Background:
    Given the time is 2027-02-20T09:00Z
    And the budget file lets each agent make "2" calls a minute

  Scenario: A call over the limit is refused, and Claude is never called
    Given the gateway is running
    When the agent asks Claude 3 questions for a case
    Then the agent is refused with status 429: The agent may make 2 calls a minute: try again in 60 seconds
    And the agent is told to wait 60 seconds
    And the agent's first 2 questions get Claude's answer, and its 3rd is refused
    And Claude was called 2 times
    And the gateway logs a warning: Refused a call: the agent has made all its calls for this minute

  Scenario: Only the first refusal in a minute is logged, so an agent in a loop can't flood the log
    Given the gateway is running
    When the agent asks Claude 5 questions for a case
    Then the gateway logs 1 warning: Refused a call: the agent has made all its calls for this minute

  Scenario: The agent is told to wait only until its minute is up
    Given the gateway is running
    And the agent asks Claude 2 questions for a case
    When 45 seconds pass
    And the agent asks Claude 1 question for a case
    Then the agent is told to wait 15 seconds

  Scenario: The agent can call again once its minute is up
    Given the gateway is running
    And the agent asks Claude 3 questions for a case
    When 1 minute passes
    And the agent asks Claude 1 question for a case
    Then the agent gets Claude's answer
    And the agent's first 2 questions get Claude's answer, and its 3rd is refused

  Scenario: Another agent's calls aren't held up by the first agent's
    Given there is another agent
    And the gateway is running
    And the agent asks Claude 3 questions for a case
    When the other agent asks Claude a question for a case
    Then the other agent gets Claude's answer
    And the first agent's first 2 questions get Claude's answer, and its 3rd is refused

  # A Scenario Outline is a scenario run once for each row of its Examples table, with <calls> and <problem> replaced
  # by that row's values.
  Scenario Outline: The gateway refuses to start with a limit that makes no sense
    Given the budget file lets each agent make "<calls>" calls a minute
    When the gateway starts
    Then it refuses to start, saying: <problem>

    Examples:
      | calls | problem                                                              |
      |       | calls_a_minute_per_agent must be a whole number of calls, at least 1 |
      | 0     | calls_a_minute_per_agent must be a whole number of calls, at least 1 |
      | 1.5   | calls_a_minute_per_agent must be a whole number of calls, at least 1 |
      | lots  | calls_a_minute_per_agent must be a whole number of calls, at least 1 |

  Scenario: The gateway refuses to start without a limit
    Given the budget file doesn't say how many calls an agent may make a minute
    When the gateway starts
    Then it refuses to start, saying: the budget file must set calls_a_minute_per_agent
