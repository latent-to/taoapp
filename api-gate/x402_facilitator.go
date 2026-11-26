package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"regexp"
	"time"

	log "github.com/sirupsen/logrus"
	x402 "github.com/x402-foundation/x402/go/v2"
	xhttp "github.com/x402-foundation/x402/go/v2/http"
)

// Payment initialization is optional: failures must not stop keyed/public traffic.
// Retry initialization by restarting the gateway after correcting the dependency.
func startX402(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err := initX402(ctx); err != nil {
		paidGateway = nil
		log.WithError(err).Error("x402 disabled: initialization failed")
	}
}

type paymentAttemptKey struct{}
type paymentAttempt struct {
	logger      *log.Entry
	rejection   *x402.SettleResponse
	transaction string
	ambiguous   bool
}

func paymentLogger(ctx context.Context) *log.Entry {
	if attempt, ok := ctx.Value(paymentAttemptKey{}).(*paymentAttempt); ok {
		return attempt.logger
	}
	return log.NewEntry(log.StandardLogger())
}

// Observe only metadata. Never log payloads, proofs, headers, or response bodies.
// The pinned SDK strips transaction hashes from terminal failures and does not
// populate ProcessSettleResult.SettleResponse on failure, so inspect the original
// facilitator response before either transformation.
type observedFacilitator struct{ x402.FacilitatorClient }

func (f observedFacilitator) Verify(ctx context.Context, payload, requirements []byte) (*x402.VerifyResponse, error) {
	result, err := f.FacilitatorClient.Verify(ctx, payload, requirements)
	if err != nil {
		paymentLogger(ctx).WithError(safeFacilitatorError(err)).Error("x402: facilitator verification failed")
	} else if result != nil && !result.IsValid {
		paymentLogger(ctx).WithField("error_reason", safePaymentReason(result.InvalidReason)).Warn("x402: facilitator rejected proof")
	}
	if err != nil {
		var typed *x402.SettleError
		var verify *x402.VerifyError
		if !errors.As(err, &typed) && !errors.As(err, &verify) {
			err = safeFacilitatorError(err)
		}
	}
	return result, err
}

func (f observedFacilitator) Settle(ctx context.Context, payload, requirements []byte) (*x402.SettleResponse, error) {
	result, err := f.FacilitatorClient.Settle(ctx, payload, requirements)
	observed := result
	var rejection *x402.SettleError
	if errors.As(err, &rejection) {
		observed = &x402.SettleResponse{ErrorReason: rejection.ErrorReason, Transaction: rejection.Transaction}
	}
	if attempt, ok := ctx.Value(paymentAttemptKey{}).(*paymentAttempt); ok {
		attempt.rejection = observed
		if observed != nil && observed.Transaction != "" {
			attempt.transaction = observed.Transaction
		}
		// A later rejection cannot erase evidence of a prior ambiguous attempt.
		if observed == nil || (!observed.Success && !terminalPaymentReason(observed.ErrorReason)) {
			attempt.ambiguous = true
		}
	}
	logger := paymentLogger(ctx)
	if observed != nil {
		logger = logger.WithFields(log.Fields{"error_reason": safePaymentReason(observed.ErrorReason), "transaction": observed.Transaction})
	}
	if err != nil {
		logger.WithError(safeFacilitatorError(err)).Error("x402: facilitator settlement failed")
	} else if result != nil && !result.Success {
		logger.Warn("x402: facilitator rejected settlement")
	}
	if err != nil {
		var typed *x402.SettleError
		var verify *x402.VerifyError
		if !errors.As(err, &typed) && !errors.As(err, &verify) {
			err = safeFacilitatorError(err)
		}
	}
	return result, err
}

func (a *paymentAttempt) terminalRejection() bool {
	return !a.ambiguous && a.transaction == "" && a.rejection != nil && !a.rejection.Success && terminalPaymentReason(a.rejection.ErrorReason)
}

// Conservative pre-broadcast allowlist from CDP's documented settlement reasons:
// https://docs.cdp.coinbase.com/api-reference/v2/rest-api/x402-facilitator/settle-payment
// Do not match all invalid_*: receipt/transfer failures and used nonces can follow
// broadcast. Unknown reasons, transport failures, and settlement_pending stay held.
func terminalPaymentReason(reason string) bool {
	switch reason {
	case "insufficient_funds", "invalid_signature", "invalid_scheme", "invalid_network",
		"invalid_x402_version", "invalid_payment_requirements", "invalid_payload",
		"invalid_exact_evm_payload_authorization_value", "invalid_exact_evm_payload_authorization_value_too_low",
		"invalid_exact_evm_payload_authorization_valid_after", "invalid_exact_evm_payload_authorization_valid_before",
		"invalid_exact_evm_payload_authorization_typed_data_message",
		"invalid_exact_evm_payload_signature", "invalid_exact_evm_payload_signature_address",
		"invalid_exact_evm_payload_missing_signature", "invalid_exact_evm_signature_format",
		"invalid_exact_evm_signature", "invalid_exact_evm_insufficient_balance":
		return true
	default:
		return false
	}
}

// SDK errors can embed entire HTTP bodies. Keep status/category and typed reason,
// never an arbitrary error message or facilitator errorMessage.
var paymentReasonPattern = regexp.MustCompile(`^[a-zA-Z0-9_]{1,128}$`)
var facilitatorHTTPError = regexp.MustCompile(`facilitator (verify|settle|supported) failed \([0-9]{3}\)`)

func safePaymentReason(reason string) string {
	if reason == "" || paymentReasonPattern.MatchString(reason) {
		return reason
	}
	return "unclassified_error"
}
func safeFacilitatorError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	var transport net.Error
	if errors.As(err, &transport) {
		if transport.Timeout() {
			return fmt.Errorf("facilitator transport timeout")
		}
		return fmt.Errorf("facilitator transport error (%T)", transport)
	}
	var malformed *xhttp.FacilitatorResponseError
	if errors.As(err, &malformed) {
		return fmt.Errorf("malformed facilitator response")
	}
	var settle *x402.SettleError
	if errors.As(err, &settle) {
		return fmt.Errorf("facilitator rejected settlement: %s", safePaymentReason(settle.ErrorReason))
	}
	var verify *x402.VerifyError
	if errors.As(err, &verify) {
		return fmt.Errorf("facilitator rejected verification: %s", safePaymentReason(verify.InvalidReason))
	}
	if status := facilitatorHTTPError.FindString(err.Error()); status != "" {
		return errors.New(status)
	}
	return fmt.Errorf("facilitator error (%T)", err)
}

func (f observedFacilitator) GetSupported(ctx context.Context) (x402.SupportedResponse, error) {
	result, err := f.FacilitatorClient.GetSupported(ctx)
	if err != nil {
		err = safeFacilitatorError(err)
	}
	return result, err
}
