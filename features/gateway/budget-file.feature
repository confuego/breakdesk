@gateway
Feature: The gateway starts only with a budget that makes sense
  As Leo, the platform owner, I want the gateway to refuse to start when its budget makes no sense, so that a typo
  in a limit can't let Claude calls through unchecked.

  The budget file sets a monthly and a daily limit, in dollars. A limit set in the environment replaces the one in
  the file, so a deployment can change a limit without changing the file.

  Scenario: A limit set in the environment replaces the one in the budget file
    Given the budget file sets the monthly limit to $50.00
    And the environment sets BUDGET_MONTHLY_USD to 25
    When the gateway starts
    Then the monthly limit is $25.00

  Scenario: The gateway refuses to start without a budget file
    Given there is no budget file
    When the gateway starts
    Then it refuses to start, saying: Couldn't read the budget file

  Scenario: The gateway refuses to start with a budget file that isn't YAML
    Given the budget file is "limits: [monthly_usd: 50"
    When the gateway starts
    Then it refuses to start, saying: it isn't valid YAML

  Scenario: The gateway refuses to start with a budget file that has no limits
    Given the budget file is "prices: {}"
    When the gateway starts
    Then it refuses to start, saying: the budget file must set a monthly limit

  # A Scenario Outline is a scenario run once for each row of its Examples table, with <monthly>, <daily> and
  # <problem> replaced by that row's values.
  Scenario Outline: The gateway refuses to start with a limit that makes no sense
    Given the budget file sets the monthly limit to "<monthly>" and the daily limit to "<daily>"
    When the gateway starts
    Then it refuses to start, saying: <problem>

    Examples:
      | monthly | daily | problem                                                    |
      | -1.00   | 5.00  | the monthly limit can't be negative                        |
      | 50.00   | 60.00 | the daily limit can't be more than the monthly limit       |
      | 50.00   |       | the budget file must set a daily limit                     |
      | fifty   | 5.00  | the monthly limit must be a number of dollars, not "fifty" |
      | 50.00   | $5    | the daily limit must be a number of dollars, not "$5"      |
      | lots    | 5.00  | the monthly limit must be a number of dollars, not "lots"  |
