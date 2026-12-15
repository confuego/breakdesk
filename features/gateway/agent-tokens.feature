@gateway
Feature: Agent tokens stop working on a set day, and can be swapped while the gateway runs
  As the platform owner, I want each agent's token to stop working on a day I choose, and to swap it for a new one
  without restarting the gateway, so that a stolen token works only for a limited time, and renewing one doesn't stop
  every other agent.

  Each agent has one token. To renew it, the platform owner puts the new token's hash in the agents file in place of
  the old one, then gives the agent its new token. The gateway reads the changed file by itself.

  Scenario: A call with an expired token is refused, and Claude is never called
    Given the time is 2027-03-02
    And the agent's token expires on 2027-03-01
    And the gateway is running
    When an agent asks Claude a question for a case
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key
    And Claude was not called
    And the gateway logs a warning: Refused a call with an expired agent token

  Scenario: A token whose expiry is a day stops working as that day starts, in UTC
    Given the time is 2027-02-28T23:59:59Z
    And the agent's token expires on 2027-03-01
    And the gateway is running
    When an agent asks Claude a question for a case
    Then the agent gets Claude's answer
    When 1 second passes
    And an agent asks Claude a question for a case
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key

  Scenario: A token whose expiry is an exact time stops working at that moment
    Given the time is 2027-03-01T09:29:59Z
    And the agent's token expires at 2027-03-01T09:30Z
    And the gateway is running
    When an agent asks Claude a question for a case
    Then the agent gets Claude's answer
    When 1 second passes
    And an agent asks Claude a question for a case
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key

  Scenario: An expiry written with an offset is read as that moment, not as UTC
    # 09:30 at +05:00 is 04:30 in UTC. Read as UTC, the token would work for 5 more hours.
    Given the time is 2027-03-01T04:30Z
    And the agent's token expires at 2027-03-01T09:30+05:00
    And the gateway is running
    When an agent asks Claude a question for a case
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key

  Scenario: A token that expires within 14 days still works, and the gateway warns that it needs renewing
    Given the time is 2027-03-10
    And the agent's token expires on 2027-03-15
    And the gateway is running
    When an agent asks Claude a question for a case
    Then the agent gets Claude's answer
    And the gateway logs a warning: This agent token expires soon

  Scenario: A token swapped in the agents file works at once, and the old one stops working
    Given the gateway is running
    When the agents file is changed to give the agent a new token
    And an agent asks Claude a question for a case
    Then the agent gets Claude's answer
    When someone asks Claude a question with the agent's old token
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key

  Scenario: A changed agents file that can't be used is ignored, and agents keep working
    Given the gateway is running
    When the agents file is changed to "agents: {}"
    Then the gateway logs an error: The agents file can't be used: it must name at least one agent
    When an agent asks Claude a question for a case
    Then the agent gets Claude's answer

  # Kubernetes doesn't rewrite a Secret's file: it writes the new version to a new folder and swaps a link to it.
  Scenario: A token swapped the way Kubernetes updates a Secret works at once, and the old one stops working
    Given the agents file is mounted the way Kubernetes mounts a Secret
    And the gateway is running
    When the Secret is updated to give the agent a new token
    And an agent asks Claude a question for a case
    Then the agent gets Claude's answer
    When someone asks Claude a question with the agent's old token
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key
