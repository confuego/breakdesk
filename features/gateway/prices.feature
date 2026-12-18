@gateway
Feature: The gateway only makes calls it can price
  As the platform owner, I want the gateway to refuse a call to Claude when it can't work out what the call will
  cost, so that no spending goes uncounted.

  The budget file lists what each model costs. Most of a call's options are charged by the token, at the model's
  price. The gateway refuses any option that isn't, such as web search, which costs extra for each search.

  Scenario: The budget file the gateway comes with can be used
    Given the budget file is the one the gateway comes with
    When the gateway starts
    Then it says it's ready for calls

  Scenario: The gateway refuses to start without any prices
    Given the budget file is "limits: {monthly_usd: 50, daily_usd: 5}"
    When the gateway starts
    Then it refuses to start, saying: the budget file must list at least one model's prices

  # A Scenario Outline is a scenario run once for each row of its Examples table, with <kind>, <price> and <problem>
  # replaced by that row's values.
  Scenario Outline: The gateway refuses to start with a price that makes no sense
    Given the budget file's "<kind>" price for a model is "<price>"
    When the gateway starts
    Then it refuses to start, saying: <problem>

    Examples:
      | kind        | price                   | problem                                                   |
      | output      |                         | output must be                                            |
      | output      | 0                       | output must be a price above zero                         |
      | output      | -1                      | output must be a number of dollars that isn't negative    |
      | output      | 2000                    | output must be a price of at most $100 per million tokens |
      | input       | 100.01                  | input must be a price of at most $100 per million tokens  |
      | cache_read  | cheap                   | cache_read must be a number of dollars                    |
      | outputs     | 5                       | outputs must be removed                                   |
      | long_prompt | {threshold_tokens: 100} | long_prompt.input must be                                 |

  Scenario: The gateway takes the highest price it allows
    Given the budget file's "output" price for a model is "100"
    When the gateway starts
    Then it says it's ready for calls

  Scenario: A call to a model with no price is refused, and Claude is never called
    Given the gateway is running
    When an agent asks "claude-unpriced" a question
    Then the agent is refused with status 400: The gateway has no price for the model "claude-unpriced"
    And Claude was not called
    And the gateway logs a warning: Refused a call the gateway can't price

  Scenario: A call that uses a tool the agent runs itself is passed on whole
    Given the gateway is running
    When an agent asks Claude a question, adding {"tools": [{"name": "find_order", "input_schema": {"type": "object"}}]}
    Then the agent gets Claude's answer
    And Claude got the agent's whole question

  Scenario Outline: A call with an option that costs extra is refused, and Claude is never called
    Given the gateway is running
    When an agent asks Claude a question, adding <option>
    Then the agent is refused with status 400: <problem>
    And Claude was not called

    Examples:
      | option                                                             | problem                                            |
      | {"speed": "fast"}                                                  | The gateway can't price the option "speed"         |
      | {"inference_geo": "us"}                                            | The gateway can't price the option "inference_geo" |
      | {"tools": [{"type": "web_search_20260318", "name": "web_search"}]} | The gateway can't price Anthropic's own tools      |

  Scenario: A call that uses a beta feature is refused, and Claude is never called
    Given the gateway is running
    When an agent asks Claude a question using a beta feature
    Then the agent is refused with status 400: The gateway can't price Anthropic's beta features
    And Claude was not called

  Scenario: A call with several problems is told about all of them at once
    Given the gateway is running
    When an agent asks Claude a question, adding {"model": "claude-unpriced", "speed": "fast", "inference_geo": "us"}
    Then the agent is refused with status 400: The gateway has no price for the model "claude-unpriced"
    And the agent is refused with status 400: The gateway can't price the option "speed"
    And the agent is refused with status 400: The gateway can't price the option "inference_geo"
    And Claude was not called

  Scenario: A refusal lists the first five problems, however many there are
    Given the gateway is running
    When an agent asks Claude a question, adding {"a": 1, "b": 1, "c": 1, "d": 1, "e": 1, "f": 1, "g": 1}
    Then the agent is refused with status 400: The gateway can't price the option "e"; and 2 more
    And Claude was not called

  # JSON can repeat a key. If the gateway checked one of them and Claude read the other, an agent could call a model
  # that has no price.
  Scenario: A call that names two models reaches Claude with only the one the gateway checked
    Given the gateway is running
    When an agent sends a call that names "claude-unpriced" first and a model with a price second
    Then Claude got a call that names only the model with a price

  Scenario: A call that isn't JSON is refused
    Given the gateway is running
    When an agent sends a call that isn't JSON
    Then the agent is refused with status 400: The call must be JSON with a model's name
    And Claude was not called
    And the gateway logs the reason: must be a JSON string
    And the gateway's log doesn't show what the agent asked

  Scenario Outline: A badly formed call is refused, and the gateway logs the first thing wrong with it
    Given the gateway is running
    When an agent asks Claude a question, adding <option>
    Then the agent is refused with status 400: any tools must be a list of objects
    And Claude was not called
    And the gateway logs the reason: <reason>

    Examples:
      | option                                 | reason                                  |
      | {"model": 5}                           | model must be a string                  |
      | {"tools": "find_order"}                | tools must be an array                  |
      | {"tools": [{"name": "find_order"}, 2]} | tools[1]: must be an object             |
      | {"tools": [{"type": 3}, 2]}            | tools[0]: type must be a string or null |
