@gateway
Feature: The gateway starts only with its agents' tokens and a way to call Claude
  As the platform owner, I want the gateway to refuse to start when it can't tell agents apart or can't call
  Claude, so that a mistake in its settings is found when it starts, not by the first agent's call.

  The agents file lists each agent's name with a SHA-256 hash of its one token, never the token itself, and the day
  the token stops working. In the cluster it's a Kubernetes Secret.

  Scenario: The gateway refuses to start without an agents file
    Given there is no agents file
    When the gateway starts
    Then it refuses to start, saying: Couldn't read the agents file

  # An agent has one token, so a second hash ("hashes") is refused: two working tokens are twice as much to steal.
  # A Scenario Outline is a scenario run once for each row of its Examples table, with <file> and <problem>
  # replaced by that row's values. HASH stands for a real SHA-256 hash, 64 characters long.
  Scenario Outline: The gateway refuses to start with an agents file that makes no sense
    Given the agents file is "<file>"
    When the gateway starts
    Then it refuses to start, saying: <problem>

    Examples:
      | file                                                                                       | problem                                                           |
      | agents: [                                                                                  | it isn't valid YAML                                               |
      | agents: {}                                                                                 | it must name at least one agent                                   |
      | agents: { an-agent: { hash: secret, expires: 2027-03-01 } }                                | must be a SHA-256 hash in hex                                     |
      | agents: { an-agent: { hash: HASH, expires: next week } }                                   | must be a day such as 2027-03-01, or a date and time              |
      | agents: { an-agent: { hash: HASH, expires: 2027-02-31 } }                                  | must be a day such as 2027-03-01, or a date and time              |
      | agents: { an-agent: { hash: HASH, expires: 2027-03 } }                                     | must be a day such as 2027-03-01, or a date and time              |
      | agents: { an-agent: { hash: HASH, expires: 2027 } }                                        | must be a day such as 2027-03-01, or a date and time              |
      | agents: { an-agent: { hash: HASH } }                                                       | expires must be                                                   |
      | agents: { an-agent: { hash: HASH, expires: 2027-03-01, hashes: [] } }                      | hashes must be removed                                            |
      | agents: { An Agent: { hash: HASH, expires: 2027-03-01 } }                                  | "An Agent" must be a name of lowercase letters, digits and dashes |
      | agents: { a: { hash: HASH, expires: 2027-03-01 }, b: { hash: HASH, expires: 2027-03-01 } } | a and b have the same token                                       |
      | tokens: {}                                                                                 | tokens must be removed                                            |

  Scenario: The gateway refuses to start without an Anthropic key
    Given the environment doesn't set ANTHROPIC_API_KEY
    When the gateway starts
    Then it refuses to start, saying: ANTHROPIC_API_KEY must be set

  Scenario: The gateway refuses to start when Anthropic's URL isn't a URL
    Given the environment sets ANTHROPIC_API_URL to nowhere
    When the gateway starts
    Then it refuses to start, saying: ANTHROPIC_API_URL must be a URL, not "nowhere"
