//go:build e2e

package main

// End-to-end tests drive the app through MyGo's automation socket. Builds
// with the e2e tag listen on MYGO_AUTOMATION; release builds leave it out.
import _ "github.com/egoist/mygo/plugins/automation"
