package data

import _ "embed"

// CitiesJSON embeds the authoritative city contract file so isolated Go test
// fixtures without data/cities.json still use the exact same JSON source.
//
//go:embed cities.json
var CitiesJSON []byte
