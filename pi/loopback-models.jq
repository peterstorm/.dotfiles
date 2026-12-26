# pi/models.json for a host that reaches desktop only through `vllm-forward` (the work Mac):
# every provider at desktop's LAN address moves to the same port on localhost, with that host's
# own key command ($apiKey). By address, not by name, so a provider added for another desktop
# port is never left on the LAN address. lib/vllm-forward.nix must carry each port it yields;
# tests/inference-api-key-contract.sh runs this filter and checks both.
.providers |= map_values(
  if (.baseUrl // "") | startswith("http://192.168.0.80:")
  then .baseUrl |= sub("^http://192\\.168\\.0\\.80:"; "http://localhost:") | .apiKey = $apiKey
  else . end
)
