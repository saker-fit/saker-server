# Saker in Home Assistant

Shows today's calories, protein, water, weight, steps and training from your
Saker account in Home Assistant, so you can put them on a dashboard or use
them in automations. It works with Saker Cloud (`saker.fit`) and with your own
Saker server, version 0.11.0 or newer.

It only reads. It uses a personal access key that can see a short summary of
your day and nothing else, and numbers that came from Garmin are left out.

## Set it up

1. In the Saker app open **Settings → Personal access keys**, tap **New key**
   and copy the key. It is shown once.
2. In Home Assistant, install the integration:
   - **With HACS:** open HACS, then the three dots → **Custom repositories**.
     Add `https://github.com/saker-fit/saker-server` with the type
     **Integration**, then find **Saker** and download it.
   - **By hand:** copy the folder `custom_components/saker` from this
     repository into the `custom_components` folder beside your
     `configuration.yaml`.
3. Restart Home Assistant.
4. Open **Settings → Devices & services → Add integration → Saker**. Enter
   `saker.fit`, or your own server's address, and paste the key.

Home Assistant has to reach the server over HTTPS. If yours is private through
Tailscale, the computer that runs Home Assistant needs Tailscale too.

## What you get

| Entity | Shows |
| --- | --- |
| Calories eaten, Calorie target, Calories left | Today, against your goal |
| Protein, Protein target, Carbs, Fat | Today, in grams |
| Water | Today |
| Weight, Last weigh-in | Your latest weigh-in |
| Steps | Today, from your phone's health app |
| Sessions this week, Training time this week, Week streak | Weeks start on Monday |
| Last workout, Next workout | The name, with its date and type as attributes |
| Trained today | On once you have trained today |
| Fasting, Fasting since | Your running fast |

The numbers refresh every five minutes, and days follow the time zone in your
Saker profile. A number you have not set or logged is shown as unknown.

If you use your own calorie changes for travel or illness ("Life happens"),
those stay on your phone, so the calorie target here is the normal one.

## An example

Remind yourself in the evening when you have not trained and nothing is
stopping you:

```yaml
automation:
  - alias: Training reminder
    triggers:
      - trigger: time
        at: "18:00:00"
    conditions:
      - condition: state
        entity_id: binary_sensor.saker_trained_today
        state: "off"
      - condition: template
        value_template: >
          {{ state_attr('sensor.saker_next_workout', 'date') == now().date() | string }}
    actions:
      - action: notify.notify
        data:
          message: "Today: {{ states('sensor.saker_next_workout') }}"
```

## Your own scripts

The key works for anything that can send a web request. Ask the server where
its API is, then read the summary:

```bash
curl https://fit.example.com/.well-known/saker        # "api_base_uri"
curl -H "Authorization: Bearer skr_..." https://fit.example.com/api/v1/personal/summary
```

Saker Cloud's API is at `https://api.saker.fit/api/v1`. Up to 60 requests a
minute are answered.

## Ending a key

In the app, open **Settings → Personal access keys** and tap the bin beside
the key. It stops working at once, and Home Assistant asks for a new one.
