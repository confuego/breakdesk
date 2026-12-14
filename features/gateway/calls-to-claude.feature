@gateway
Feature: Agents call Claude through the gateway, and only with their own token and a case
  As the platform owner, I want every call to Claude to go through the gateway, from an agent that proves who it
  is and names the case it's for, so that nobody else can spend the budget, and every call can be counted against
  its case.

  An agent uses Anthropic's SDK, with the gateway's URL as the SDK's base URL, its own token as the API key, and the
  case in the breakdesk-case header. The gateway passes the call on to Claude with its own Anthropic key, so agents
  never hold that key.

  Background:
    Given the gateway is running

  Scenario: An agent's call is passed on to Claude, and the agent gets Claude's answer
    When an agent asks Claude a question for a case
    Then the agent gets Claude's answer
    And Claude got the call with the gateway's own API key, not the agent's token
    And Claude wasn't told which case the call was for
    And the gateway logs the call with the agent, the case and the status 200

  Scenario: An agent on an older SDK, which sends its token as x-api-key, is let in too
    When an agent asks Claude a question for a case, sending its token as x-api-key
    Then the agent gets Claude's answer
    And Claude got the call with the gateway's own API key in x-api-key

  # Claude can send its answer in pieces as it writes it, over the same HTTP response (server-sent events).
  Scenario: An answer Claude sends in pieces as it writes it reaches the agent whole
    When an agent asks Claude a question for a case, with the answer sent in pieces
    Then the agent gets Claude's answer

  Scenario: A call without a token is refused, and Claude is never called
    When someone asks Claude a question without a token
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key
    And Claude was not called

  # The token is checked before the case, so someone without a token learns nothing about cases.
  Scenario: A call with neither a token nor a case is refused for its token first
    When someone asks Claude a question with neither a token nor a case
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key
    And Claude was not called

  Scenario: A call with a token the gateway doesn't know is refused, and Claude is never called
    When someone asks Claude a question with a token the gateway doesn't know
    Then the agent is refused with status 401: The gateway needs a valid agent token as the API key
    And Claude was not called

  Scenario: A call that doesn't say which case it's for is refused
    When an agent asks Claude a question without saying which case it's for
    Then the agent is refused with status 400: Every call must name its case in the breakdesk-case header
    And Claude was not called

  # A case ID ends up in log lines, so one with spaces or line breaks could make a log line misleading.
  Scenario: A call whose case isn't a plain ID is refused
    When an agent asks Claude a question with the case "CASE 1; drop"
    Then the agent is refused with status 400: Every call must name its case in the breakdesk-case header
    And Claude was not called

  # Claude's own message can name the gateway's Anthropic account or settings, so only its status and type are
  # passed back, with the gateway's own message. The original is logged.
  Scenario: When Claude answers with an error, the agent gets its status and type, and the gateway logs Claude's message
    When an agent asks Claude a question and Claude answers with an error
    Then the agent gets Claude's error: status 529, overloaded_error
    And the agent is refused with status 529: Claude answered with an error: overloaded_error
    And the gateway logs Claude's error message with the agent, the case and the status 529

  Scenario: The agent gets back only the headers it needs from Claude
    When an agent asks Claude a question for a case
    Then the agent's answer has only the content-type header from Claude

  Scenario: When Claude can't be reached, the agent is told so
    Given Claude can't be reached
    When an agent asks Claude a question for a case
    Then the agent is refused with status 502: The gateway couldn't reach Claude
